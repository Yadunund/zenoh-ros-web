// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier: the ros layer against a real rmw_zenohd and rclcpp nodes (demo_nodes_cpp, tf2_ros,
// and the helpers of bench/publisher). Skipped when the ROS installation is missing.

import { existsSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { Session } from "../../src/zenoh/index.js";
import {
  createContext,
  createNode,
  gidOf,
  parseEntity,
  QoS,
  ServiceUnavailableError,
  type MessageInfo,
  type Node,
  type RosContext,
  type StandardMessages,
} from "../../src/ros/index.js";
import { benchBinary, LIVE_AVAILABLE, LiveEnv, until } from "./harness.js";

const HELPERS = existsSync(benchBinary("web_interop")) && existsSync(benchBinary("fixture_rpc"));
type Str = StandardMessages["example_interfaces/msg/String"];

describe.skipIf(!LIVE_AVAILABLE)("live: ros layer against rmw_zenohd and rclcpp", () => {
  let env: LiveEnv;
  const sessions: Session[] = [];
  const contexts: RosContext[] = [];

  async function connect(): Promise<Session> {
    const s = await Session.open(env.wsUrl, { onWarning: (m) => console.warn("zenoh warning:", m), reconnect: { initialDelayMs: 100, maxDelayMs: 500 } });
    sessions.push(s);
    return s;
  }

  async function node(name: string, opts: { namespace?: string } = {}): Promise<Node> {
    const ctx = createContext(await connect(), { onError: (e) => console.warn("ros error:", e.message) });
    contexts.push(ctx);
    return createNode(ctx, { name, ...opts });
  }

  beforeAll(async () => {
    env = await LiveEnv.start();
  });

  // Each test starts with no entities of an earlier one in the graph.
  afterEach(() => {
    for (const c of contexts.splice(0)) c.close();
    for (const s of sessions.splice(0)) s.close();
  });

  afterAll(async () => {
    await env.stop();
  });

  describe("topics", () => {
    test("a demo_nodes_cpp listener hears messages published through the ros layer", async () => {
      const listener = env.spawnRos("listener", "demo_nodes_cpp/listener");
      const n = await node("web_pub");
      const pub = n.createPublisher("/chatter", "example_interfaces/msg/String");
      await until("the listener's subscription in the graph", () => n.graph.subscriptions("/chatter").some((s) => !s.local));
      await until("the listener to hear the message", () => {
        pub.publish({ data: "from the ros layer" });
        return env.log(listener).includes("I heard: [from the ros layer]");
      });
      await env.processes.stop(listener);
    });

    test("messages from a demo_nodes_cpp talker arrive decoded; the publisher GID in the info is the one the graph lists", async () => {
      const talker = env.spawnRos("talker", "demo_nodes_cpp/talker");
      const n = await node("web_sub");
      const got: { msg: Str; info: MessageInfo }[] = [];
      n.createSubscription("/chatter", "example_interfaces/msg/String", (msg, info) => got.push({ msg, info }));
      await until("three messages", () => got.length >= 3);
      expect(got[0]?.msg.data).toMatch(/^Hello World: \d+$/);
      const seqs = got.map((g) => g.info.sequence);
      expect(seqs.every((s, i) => i === 0 || s > (seqs[i - 1] as bigint))).toBe(true);
      expect(Math.abs(Number(got[0]?.info.sourceTimestampNs) / 1e6 - Date.now())).toBeLessThan(60_000);
      await until("the talker in the graph", () => n.graph.publishers("/chatter").some((p) => !p.local));
      const remote = n.graph.publishers("/chatter").find((p) => !p.local);
      expect(remote?.node).toBe("/talker");
      expect(remote?.type).toBe("example_interfaces/msg/String");
      // The GID rmw_zenoh puts in the attachment is the hash of the publisher's token: computed here from the token alone.
      expect(Array.from(got[0]?.info.publisherGid ?? [])).toEqual(Array.from(remote?.gid ?? []));
      await env.processes.stop(talker);
    });

    test.skipIf(!HELPERS)("an rclcpp subscriber of Image and one of PointCloud2 receive what the ros layer publishes", async () => {
      const subImage = env.spawnBench("sub-image", "web_interop", ["sub_image", "/web/image"]);
      const subCloud = env.spawnBench("sub-cloud", "web_interop", ["sub_cloud", "/web/cloud"]);
      const n = await node("web_array_pub");
      const image = n.createPublisher("/web/image", "sensor_msgs/msg/Image");
      const cloud = n.createPublisher("/web/cloud", "sensor_msgs/msg/PointCloud2");
      const imageData = Uint8Array.from({ length: 64 * 48 * 3 }, (_, i) => (i * 5) % 256);
      const cloudData = Uint8Array.from({ length: 400 }, (_, i) => (i * 7) % 256);
      const sum = (a: Uint8Array): number => a.reduce((x, y) => x + y, 0);
      await until("both subscribers in the graph", () => n.graph.subscriptions("/web/image").length > 0 && n.graph.subscriptions("/web/cloud").length > 0);
      await until("the Image to arrive", () => {
        image.publish({ header: { frame_id: "ours" }, width: 64, height: 48, encoding: "rgb8", step: 192, data: imageData });
        return env.log(subImage).includes(`seq=ours size=${imageData.length} sum=${sum(imageData)}`);
      });
      await until("the PointCloud2 to arrive", () => {
        cloud.publish({ header: { frame_id: "ours" }, height: 1, width: 100, point_step: 4, row_step: 400, data: cloudData });
        return env.log(subCloud).includes(`seq=ours size=${cloudData.length} sum=${sum(cloudData)}`);
      });
      await env.processes.stop(subImage);
      await env.processes.stop(subCloud);
    });

    test.skipIf(!HELPERS)("array-type messages from an rclcpp publisher arrive on the _buf_cpu key, decoded in place", async () => {
      const pubImage = env.spawnBench("pub-image", "web_interop", ["pub_image", "/web/rimage", "20"]);
      const pubCloud = env.spawnBench("pub-cloud", "web_interop", ["pub_cloud", "/web/rcloud", "20"]);
      const n = await node("web_array_sub");
      const images: { msg: StandardMessages["sensor_msgs/msg/Image"]; info: MessageInfo }[] = [];
      n.createSubscription("/web/rimage", "sensor_msgs/msg/Image", (msg, info) => images.push({ msg, info }));
      const clouds: { payload: Uint8Array; decoded: StandardMessages["sensor_msgs/msg/PointCloud2"] }[] = [];
      n.createRawSubscription("/web/rcloud", "sensor_msgs/msg/PointCloud2", (payload) =>
        clouds.push({ payload, decoded: n.context.types.decode<StandardMessages["sensor_msgs/msg/PointCloud2"]>("sensor_msgs/msg/PointCloud2", payload) }),
      );
      await until("images and clouds", () => images.length >= 3 && clouds.length >= 3);
      const { msg, info } = images[1] as (typeof images)[number];
      expect(info.keyexpr.endsWith("/_buf_cpu")).toBe(true);
      expect(msg.width).toBe(64);
      expect(msg.encoding).toBe("rgb8");
      const seq = Number(msg.header.frame_id);
      expect(msg.data).toHaveLength(64 * 48 * 3);
      for (const i of [0, 1, 100, msg.data.length - 1]) expect(msg.data[i]).toBe((i * 3 + seq) % 256);
      const c = clouds[1] as (typeof clouds)[number];
      expect(c.decoded.data.buffer).toBe(c.payload.buffer);
      expect(c.payload.byteOffset % 8).toBe(4);
      const cseq = Number(c.decoded.header.frame_id);
      expect(c.decoded.data[10]).toBe((10 + cseq) % 251);
      await env.processes.stop(pubImage);
      await env.processes.stop(pubCloud);
    });

    test("a late subscriber gets /tf_static from tf2_ros's static_transform_publisher", async () => {
      const tf = env.spawnRos("static-tf", "tf2_ros/static_transform_publisher", ["--x", "1", "--y", "2", "--z", "3", "--frame-id", "world", "--child-frame-id", "robot"]);
      const n = await node("web_tf");
      await until("the static publisher in the graph", () => n.graph.publishers("/tf_static").length > 0);
      // The publisher published once, long before this subscription exists.
      await new Promise((r) => setTimeout(r, 1000));
      const got: StandardMessages["tf2_msgs/msg/TFMessage"][] = [];
      n.createSubscription("/tf_static", "tf2_msgs/msg/TFMessage", (m) => got.push(m), { qos: QoS.staticTransforms });
      await until("the latched transform", () => got.length >= 1);
      const t = got[0]?.transforms[0];
      expect(t?.header.frame_id).toBe("world");
      expect(t?.child_frame_id).toBe("robot");
      expect([t?.transform.translation.x, t?.transform.translation.y, t?.transform.translation.z]).toEqual([1, 2, 3]);
      // A volatile subscription would not have seen it.
      const volatile: unknown[] = [];
      n.createSubscription("/tf_static", "tf2_msgs/msg/TFMessage", (m) => volatile.push(m));
      await new Promise((r) => setTimeout(r, 1000));
      expect(volatile).toHaveLength(0);
      await env.processes.stop(tf);
    });

    test.skipIf(!HELPERS)("a late subscriber gets a latched map from an rclcpp transient-local publisher", async () => {
      const pub = env.spawnBench("map-pub", "web_interop", ["pub_map", "/web/map"]);
      const n = await node("web_map");
      await until("the map publisher in the graph", () => n.graph.publishers("/web/map").length > 0);
      await new Promise((r) => setTimeout(r, 1000));
      const got: StandardMessages["nav_msgs/msg/OccupancyGrid"][] = [];
      n.createSubscription("/web/map", "nav_msgs/msg/OccupancyGrid", (m) => got.push(m), { qos: QoS.transientLocal });
      await until("the latched map", () => got.length >= 1);
      await new Promise((r) => setTimeout(r, 500));
      expect(got).toHaveLength(1);
      const map = got[0] as (typeof got)[number];
      expect(map.info.width).toBe(4);
      expect(map.info.height).toBe(3);
      expect(map.info.resolution).toBeCloseTo(0.5);
      expect(Array.from(map.data)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      expect(map.data).toBeInstanceOf(Int8Array);
      await env.processes.stop(pub);
    });

    test.skipIf(!HELPERS)("a late rclcpp subscriber gets what a transient-local publisher of the ros layer sent earlier", async () => {
      const n = await node("web_latched");
      const pub = n.createPublisher("/web/latched_map", "nav_msgs/msg/OccupancyGrid", { qos: QoS.transientLocal });
      pub.publish({ header: { frame_id: "map" }, info: { resolution: 1, width: 4, height: 3 }, data: Int8Array.from({ length: 12 }, (_, i) => i) });
      const late = env.spawnBench("map-sub-late", "web_interop", ["sub_map", "/web/latched_map"]);
      await until("the late rclcpp subscriber to get the map", () => env.log(late).includes("map width=4 cells=0,1,2,3,4,5"));
      await env.processes.stop(late);
    });

    test.skipIf(!HELPERS)("an rclcpp transient-local subscriber that started first gets a transient-local publisher that appears later", async () => {
      const early = env.spawnBench("map-sub-early", "web_interop", ["sub_map", "/web/appearing_map"]);
      await until("the subscriber to be ready", () => env.log(early).includes("web_interop ready"));
      const n = await node("web_appearing");
      const pub = n.createPublisher("/web/appearing_map", "nav_msgs/msg/OccupancyGrid", { qos: QoS.transientLocal });
      pub.publish({ header: { frame_id: "map" }, info: { width: 4, height: 3 }, data: Int8Array.from({ length: 12 }, (_, i) => i) });
      await until("the early subscriber to get the map", () => env.log(early).includes("map width=4 cells=0,1,2,3,4,5"));
      await env.processes.stop(early);
    });
  });

  describe("services", () => {
    test("calls add_two_ints_server and gets the sum; waitForService follows the graph", async () => {
      const n = await node("web_client");
      const client = n.createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
      expect(await client.waitForService(300)).toBe(false);
      const server = env.spawnRos("add-server", "demo_nodes_cpp/add_two_ints_server");
      expect(await client.waitForService(20_000)).toBe(true);
      expect(client.serviceIsReady()).toBe(true);
      // The server's queryable can lag its token; retry until it answers.
      let sum: bigint | undefined;
      await until("the sum", async () => {
        try {
          sum = (await client.call({ a: 2, b: 3 }, { timeoutMs: 2000 })).sum;
          return true;
        } catch {
          return false;
        }
      });
      expect(sum).toBe(5n);
      expect((await client.call({ a: 9007199254740993n, b: -5 })).sum).toBe(9007199254740988n);
      await env.processes.stop(server);
    });

    test("a call with no server rejects at once with ServiceUnavailableError", async () => {
      const n = await node("web_client_none");
      const client = n.createClient("/no_such_service", "example_interfaces/srv/AddTwoInts");
      const started = Date.now();
      await expect(client.call({ a: 1, b: 2 }, { timeoutMs: 8000 })).rejects.toBeInstanceOf(ServiceUnavailableError);
      expect(Date.now() - started).toBeLessThan(1000);
    });
  });

  describe("graph", () => {
    test.skipIf(!HELPERS)("a second session lists rclcpp nodes, topics with types, services and actions, and the ros layer's own entities", async () => {
      const talker = env.spawnRos("graph-talker", "demo_nodes_cpp/talker");
      const addServer = env.spawnRos("graph-add", "demo_nodes_cpp/add_two_ints_server");
      const rpc = env.spawnBench("graph-rpc", "fixture_rpc", ["serve"]);
      const ours = await node("web_graph", { namespace: "/ui" });
      ours.createPublisher("/web/graph_pub", "geometry_msgs/msg/Twist");
      ours.createSubscription("/web/graph_sub", "sensor_msgs/msg/Image", () => undefined);
      ours.createClient("/web/graph_client", "example_interfaces/srv/AddTwoInts");

      const viewer = await node("web_viewer");
      const g = viewer.graph;
      await until("the whole graph", () =>
        g.nodes().some((x) => x.fullName === "/talker") &&
        g.services().some((s) => s.name === "/add_two_ints") &&
        g.actions().some((a) => a.name === "/fixture/rpc/fibonacci") &&
        g.nodes().some((x) => x.fullName === "/ui/web_graph"),
      );
      const names = g.nodes().map((x) => x.fullName);
      expect(names).toEqual(expect.arrayContaining(["/talker", "/add_two_ints_server", "/fixture_rpc_server", "/ui/web_graph", "/web_viewer"]));
      const topics = new Map(g.topics().map((t) => [t.name, t]));
      expect(topics.get("/chatter")).toMatchObject({ types: ["example_interfaces/msg/String"], publishers: 1 });
      expect(topics.get("/web/graph_pub")).toMatchObject({ types: ["geometry_msgs/msg/Twist"], publishers: 1, subscriptions: 0 });
      expect(topics.get("/web/graph_sub")).toMatchObject({ types: ["sensor_msgs/msg/Image"], publishers: 0, subscriptions: 1 });
      expect(topics.get("/fixture/rpc/fibonacci/_action/feedback")?.types).toEqual(["example_interfaces/action/Fibonacci_FeedbackMessage"]);
      expect(topics.get("/fixture/rpc/fibonacci/_action/status")?.types).toEqual(["action_msgs/msg/GoalStatusArray"]);
      expect(g.services().find((s) => s.name === "/add_two_ints")?.types).toEqual(["example_interfaces/srv/AddTwoInts"]);
      expect(g.actions().find((a) => a.name === "/fixture/rpc/fibonacci")).toMatchObject({ types: ["example_interfaces/action/Fibonacci"], servers: 1 });
      expect(g.clients("/web/graph_client")[0]?.node).toBe("/ui/web_graph");
      // Every token of the router parses, and the GID of an entity of the ros layer is the hash of its own token.
      const keys = await sessions[0]?.livelinessGet("@ros2_lv/0/**", 5000);
      expect((keys ?? []).every((k) => parseEntity(k) !== undefined)).toBe(true);
      const mine = (keys ?? []).find((k) => k.includes("/MP/") && k.includes("%web%graph_pub"));
      expect(mine).toBeDefined();
      expect(Array.from(g.publishers("/web/graph_pub")[0]?.gid ?? [])).toEqual(Array.from(gidOf(mine as string)));
      for (const p of [talker, addServer, rpc]) await env.processes.stop(p);
      ours.close();
      await until("our entities to leave the graph", () => !g.nodes().some((x) => x.fullName === "/ui/web_graph") && !g.topics().some((t) => t.name === "/web/graph_pub"));
    });

    test.skipIf(!HELPERS)("tokens of rclcpp publishers and subscribers of buffer types carry the backends component, as the buffer-field rule predicts", async () => {
      const pubImage = env.spawnBench("tok-image", "web_interop", ["pub_image", "/web/tok_image", "5"]);
      const subCloud = env.spawnBench("tok-cloud", "web_interop", ["sub_cloud", "/web/tok_cloud"]);
      const n = await node("web_tokens");
      await until("the endpoints", () => n.graph.publishers("/web/tok_image").length > 0 && n.graph.subscriptions("/web/tok_cloud").length > 0);
      const entities = n.graph.allEntities();
      const pubToken = entities.find((e) => e.kind === "MP" && e.topic?.name === "/web/tok_image");
      const subToken = entities.find((e) => e.kind === "MS" && e.topic?.name === "/web/tok_cloud");
      expect(pubToken?.topic?.backends).toEqual({ cpu: "" });
      expect(subToken?.topic?.backends).toEqual({ cpu: "" });
      await env.processes.stop(pubImage);
      await env.processes.stop(subCloud);
    });
  });

  describe("reconnect", () => {
    test("subscriptions, publishers, the graph and clients keep working after a router restart", async () => {
      const talker = env.spawnRos("rc-talker", "demo_nodes_cpp/talker");
      const listener = env.spawnRos("rc-listener", "demo_nodes_cpp/listener");
      const addServer = env.spawnRos("rc-add", "demo_nodes_cpp/add_two_ints_server");
      const n = await node("web_reconnect");
      const watcher = await node("web_reconnect_watcher");
      const got: Str[] = [];
      n.createSubscription("/chatter", "example_interfaces/msg/String", (m) => got.push(m));
      const pub = n.createPublisher("/chatter", "example_interfaces/msg/String");
      const client = n.createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
      await until("chatter before the restart", () => got.length >= 2);
      await until("the listener hears us before the restart", () => {
        pub.publish({ data: "before" });
        return env.log(listener).includes("I heard: [before]");
      });
      await until("the client works before the restart", async () => (await client.call({ a: 1, b: 1 }, { timeoutMs: 1500 }).catch(() => undefined))?.sum === 2n);
      await until("the watcher sees our node", () => watcher.graph.nodes().some((x) => x.fullName === "/web_reconnect"));

      await env.stopRouter();
      await until("the sessions to notice", () => sessions.every((s) => s.state === "reconnecting"), 15_000);
      const before = got.length;
      await env.startRouter();
      await until("the sessions to reopen", () => sessions.every((s) => s.state === "open"), 30_000);

      await until("chatter after the restart", () => got.length > before + 1, 30_000);
      await until("the listener hears us after the restart", () => {
        pub.publish({ data: "after" });
        return env.log(listener).includes("I heard: [after]");
      }, 30_000);
      await until("the client works after the restart", async () => (await client.call({ a: 20, b: 22 }, { timeoutMs: 1500 }).catch(() => undefined))?.sum === 42n, 30_000);
      // The watcher's cache is consistent with the router after the resync: our node is there once, and the talker is back.
      await until("the graph to settle", () => watcher.graph.nodes().filter((x) => x.fullName === "/web_reconnect").length === 1 && watcher.graph.nodes().some((x) => x.fullName === "/talker"), 30_000);
      expect(watcher.graph.publishers("/chatter").some((p) => p.node === "/web_reconnect")).toBe(true);
      for (const p of [talker, listener, addServer]) await env.processes.stop(p);
    });
  });
});
