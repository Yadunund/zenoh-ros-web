// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, expectTypeOf, test } from "vitest";
import { createCodecs, standardRegistry, typeHash } from "../../src/cdr/index.js";
import { createContext, createNode, parseAttachment, QoS, ServiceError, ServiceTimeoutError, ServiceUnavailableError, type MessageInfo, type StandardMessages } from "../../src/ros/index.js";
import { gidOf } from "../../src/ros/xxh3.js";
import { MemoryRouter } from "./memory-transport.js";

const registry = standardRegistry();
const codecs = createCodecs(registry);
const TWIST_KEY = `0/cmd_vel/geometry_msgs::msg::dds_::Twist_/${typeHash(registry, "geometry_msgs/msg/Twist")}`;

function setup() {
  const router = new MemoryRouter();
  const a = router.connect();
  const b = router.connect();
  return { router, a, b };
}

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("publishers and subscriptions", () => {
  test("a message published by one node reaches a subscription of another, decoded, with its info", async () => {
    const { a, b } = setup();
    const pub = createNode(a, { name: "pub" }).createPublisher("/cmd_vel", "geometry_msgs/msg/Twist");
    const got: { msg: StandardMessages["geometry_msgs/msg/Twist"]; info: MessageInfo }[] = [];
    createNode(b, { name: "sub" }).createSubscription("/cmd_vel", "geometry_msgs/msg/Twist", (msg, info) => got.push({ msg, info }));
    expect(pub.publish({ linear: { x: 1.5 }, angular: { z: -2 } })).toBe(true);
    pub.publish({ linear: { x: 2 } });
    expect(got).toHaveLength(2);
    expect(got[0]?.msg.linear.x).toBe(1.5);
    expect(got[0]?.msg.angular.z).toBe(-2);
    expect(got[0]?.info.keyexpr).toBe(TWIST_KEY);
    expect(got.map((g) => g.info.sequence)).toEqual([1n, 2n]);
    expect(got[0]?.info.publisherGid).toEqual(pub.gid);
    expect(Number(got[0]?.info.sourceTimestampNs) / 1e6).toBeCloseTo(Date.now(), -3);
  });

  test("samples carry rmw_zenoh's 33-byte attachment with the publisher's GID", () => {
    const { a } = setup();
    const pub = createNode(a, { name: "pub" }).createPublisher("/cmd_vel", "geometry_msgs/msg/Twist");
    pub.publish({});
    const put = a.puts[0];
    expect(put?.keyexpr).toBe(TWIST_KEY);
    expect(put?.attachment?.byteLength).toBe(33);
    const att = parseAttachment(put?.attachment);
    expect(att?.sequence).toBe(1n);
    expect(att?.gid).toEqual(pub.gid);
  });

  test("tokens: the node, then the publisher and subscription with their QoS", async () => {
    const { router, a } = setup();
    const node = createNode(a, { name: "n", namespace: "ns" });
    node.createPublisher("chatter", "std_msgs/msg/String", { qos: QoS.sensorData });
    node.createSubscription("/chatter", "std_msgs/msg/String", () => undefined);
    const zid = "00".repeat(15) + "01";
    const tokens = [...router.tokens].map((t) => t.keyexpr);
    const hash = typeHash(registry, "std_msgs/msg/String");
    expect(tokens).toEqual([
      `@ros2_lv/0/${zid}/0/0/NN/%/%ns/n`,
      `@ros2_lv/0/${zid}/0/1/MP/%/%ns/n/%ns%chatter/std_msgs::msg::dds_::String_/${hash}/2::,5:,:,:,,`,
      `@ros2_lv/0/${zid}/0/2/MS/%/%ns/n/%chatter/std_msgs::msg::dds_::String_/${hash}/::,10:,:,:,,`,
    ]);
  });

  test("entity ids are unique across the nodes of a transport; GIDs follow the token", () => {
    const { router, a } = setup();
    const n1 = createNode(a, { name: "one" });
    const n2 = createNode(a, { name: "two" });
    const p1 = n1.createPublisher("/x", "std_msgs/msg/String");
    const p2 = n2.createPublisher("/x", "std_msgs/msg/String");
    const keys = [...router.tokens].map((t) => t.keyexpr);
    expect(new Set(keys).size).toBe(keys.length);
    expect(p1.gid).not.toEqual(p2.gid);
    expect(p1.gid).toEqual(gidOf(keys[2] as string));
  });

  test("closing a node withdraws its tokens and subscribers", () => {
    const { router, a, b } = setup();
    const node = createNode(a, { name: "n" });
    node.createPublisher("/x", "std_msgs/msg/String");
    node.createSubscription("/y", "std_msgs/msg/String", () => undefined);
    expect(router.tokens.size).toBe(3);
    expect(router.subs.size).toBe(1);
    node.close();
    expect(router.tokens.size).toBe(0);
    expect(router.subs.size).toBe(0);
    createNode(b, { name: "m" }).close();
  });

  test("a raw subscription gets the payload as a view, with no decoding", () => {
    const { a, b } = setup();
    const pub = createNode(a, { name: "pub" }).createPublisher("/s", "std_msgs/msg/String");
    const got: Uint8Array[] = [];
    createNode(b, { name: "sub" }).createRawSubscription("/s", "std_msgs/msg/String", (p) => got.push(p));
    pub.publish({ data: "hello" });
    expect(got).toHaveLength(1);
    expect(codecs.decode("std_msgs/msg/String", got[0] as Uint8Array)).toEqual({ data: "hello" });
  });

  test("a failing handler reports to onError and later samples still arrive", () => {
    const { a, b } = setup();
    const errors: Error[] = [];
    const ctx = createContext(b, { onError: (e) => errors.push(e) });
    const pub = createNode(a, { name: "pub" }).createPublisher("/s", "std_msgs/msg/String");
    let n = 0;
    createNode(ctx, { name: "sub" }).createSubscription("/s", "std_msgs/msg/String", () => {
      if (n++ === 0) throw new Error("boom");
    });
    pub.publish({ data: "1" });
    pub.publish({ data: "2" });
    expect(n).toBe(2);
    expect(errors.map((e) => e.message)).toEqual(["boom"]);
  });

  test("malformed payloads go to onError", () => {
    const { a, b } = setup();
    const errors: Error[] = [];
    const sub = createNode(createContext(b, { onError: (e) => errors.push(e) }), { name: "sub" }).createSubscription("/s", "std_msgs/msg/String", () => undefined);
    const pub = createNode(a, { name: "pub" }).createPublisher("/s", "std_msgs/msg/String");
    pub.publishRaw(Uint8Array.of(0, 1, 0, 0, 255, 255, 255, 255));
    expect(errors).toHaveLength(1);
    expect(sub.received).toBe(1);
  });

  test("custom message definitions are registered at runtime", () => {
    const { a, b } = setup();
    const ctxA = createContext(a);
    const ctxB = createContext(b);
    for (const c of [ctxA, ctxB]) c.registerMessage("my_pkg/msg/Thing", "string label\nint64 count\nfloat32[3] v");
    const pub = createNode(ctxA, { name: "p" }).createPublisher<{ label: string; count: bigint; v: Float32Array }>("/thing", "my_pkg/msg/Thing");
    const got: { label: string; count: bigint; v: Float32Array }[] = [];
    createNode(ctxB, { name: "s" }).createSubscription<{ label: string; count: bigint; v: Float32Array }>("/thing", "my_pkg/msg/Thing", (m) => got.push(m));
    pub.publish({ label: "x", count: 5n, v: [1, 2, 3] });
    expect(got[0]).toEqual({ label: "x", count: 5n, v: new Float32Array([1, 2, 3]) });
  });

  test("an unknown type is an error that names it", () => {
    const { a } = setup();
    expect(() => createNode(a, { name: "n" }).createPublisher("/x", "nope/msg/Missing")).toThrow(/nope\/msg\/Missing/);
  });

  test("bounded-length violations on publish throw", () => {
    const { a } = setup();
    const ctx = createContext(a);
    ctx.registerMessage("my_pkg/msg/Small", "string<=3 name");
    const pub = createNode(ctx, { name: "n" }).createPublisher("/small", "my_pkg/msg/Small");
    expect(() => pub.publish({ name: "abcd" })).toThrow(/exceeds its bound of 3/);
  });

  test("the message types are inferred for the bundled definitions", () => {
    const { a } = setup();
    const node = createNode(a, { name: "n" });
    const pub = node.createPublisher("/x", "sensor_msgs/msg/PointCloud2");
    pub.publish({ height: 1, data: [1, 2, 3], header: { frame_id: "map" } });
    node.createSubscription("/x", "sensor_msgs/msg/PointCloud2", (m) => {
      expectTypeOf(m.data).toEqualTypeOf<Uint8Array>();
      expectTypeOf(m.header.stamp.sec).toEqualTypeOf<number>();
      expectTypeOf(m.width).toEqualTypeOf<number>();
    });
    node.createSubscription("/y", "nav_msgs/msg/Odometry", (m) => {
      expectTypeOf(m.pose.pose.position.x).toEqualTypeOf<number>();
      expectTypeOf(m.pose.covariance).toEqualTypeOf<Float64Array>();
    });
    node.createSubscription("/z", "sensor_msgs/msg/CompressedImage", (m) => expectTypeOf(m.format).toEqualTypeOf<string>());
    const client = node.createClient("/add", "example_interfaces/srv/AddTwoInts");
    expectTypeOf(client.call).parameter(0).toEqualTypeOf<{ a?: bigint | number; b?: bigint | number }>();
    expectTypeOf<Awaited<ReturnType<typeof client.call>>>().toEqualTypeOf<{ sum: bigint }>();
  });
});

describe("buffer-field types", () => {
  test("a subscription's token announces the cpu backend and it listens on the plain and _buf_cpu keys", () => {
    const { router, a } = setup();
    const node = createNode(a, { name: "n" });
    const sub = node.createSubscription("/image", "sensor_msgs/msg/Image", () => undefined);
    const hash = typeHash(registry, "sensor_msgs/msg/Image");
    const key = `0/image/sensor_msgs::msg::dds_::Image_/${hash}`;
    expect(sub.keyexprs).toEqual([key, `${key}/_buf_cpu`]);
    expect([...router.subs].map((s) => s.keyexpr)).toEqual([key, `${key}/_buf_cpu`]);
    const token = [...router.tokens].map((t) => t.keyexpr).find((k) => k.includes("/MS/"));
    expect(token?.endsWith(`/${hash}/::,10:,:,:,,/backends:cpu:`)).toBe(true);
  });

  test("samples on either key reach the handler", () => {
    const { a, b } = setup();
    const got: number[] = [];
    const sub = createNode(b, { name: "s" }).createRawSubscription("/image", "sensor_msgs/msg/Image", (p) => got.push(p.byteLength));
    const [plain, buf] = sub.keyexprs as [string, string];
    a.put(plain, new Uint8Array(10));
    a.put(buf, new Uint8Array(20));
    expect(got).toEqual([10, 20]);
  });

  test("a transient-local subscription and a type without buffer fields use no backends", () => {
    const { router, a } = setup();
    const node = createNode(a, { name: "n" });
    const sub = node.createSubscription("/map", "nav_msgs/msg/OccupancyGrid", () => undefined, { qos: QoS.transientLocal });
    expect(sub.keyexprs).toHaveLength(1);
    node.createSubscription("/img", "sensor_msgs/msg/Image", () => undefined, { qos: QoS.transientLocal });
    node.createSubscription("/js", "sensor_msgs/msg/JointState", () => undefined);
    for (const t of router.tokens) if (t.keyexpr.includes("/MS/")) expect(t.keyexpr).not.toContain("backends");
  });

  test("a publisher of a buffer type publishes on the plain key with no backends", () => {
    const { router, a } = setup();
    const pub = createNode(a, { name: "n" }).createPublisher("/image", "sensor_msgs/msg/Image");
    pub.publish({});
    expect(a.puts[0]?.keyexpr).toBe(pub.keyexpr);
    for (const t of router.tokens) expect(t.keyexpr).not.toContain("backends");
  });
});

describe("service clients", () => {
  const SERVICE_HASH = typeHash(registry, "example_interfaces/srv/AddTwoInts");
  const KEY = `0/add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}`;

  function server(router: MemoryRouter, opts: { delayMs?: number; error?: boolean } = {}) {
    const t = router.connect();
    const seen: { payload?: Uint8Array; attachment?: Uint8Array }[] = [];
    t.declareToken(`@ros2_lv/0/${"99".padEnd(32, "0")}/0/1/SS/%/%/server/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}/::,10:,:,:,,`);
    t.declareQueryable(KEY, (q) => {
      seen.push({ ...(q.payload ? { payload: q.payload } : {}), ...(q.attachment ? { attachment: q.attachment } : {}) });
      const respond = (): void => {
        if (!opts.error) {
          const req = codecs.decode<{ a: bigint; b: bigint }>("example_interfaces/srv/AddTwoInts_Request", q.payload as Uint8Array);
          q.reply(codecs.encode("example_interfaces/srv/AddTwoInts_Response", { sum: req.a + req.b }), { attachment: q.attachment });
        }
        q.finish();
      };
      if (opts.delayMs) setTimeout(respond, opts.delayMs);
      else respond();
    });
    return { t, seen };
  }

  test("a call sends the request with an attachment and decodes the response", async () => {
    const { router, a } = setup();
    const srv = server(router);
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    expect(await client.call({ a: 2, b: 40n })).toEqual({ sum: 42n });
    expect(await client.call({ a: 1, b: 1 })).toEqual({ sum: 2n });
    const atts = srv.seen.map((s) => parseAttachment(s.attachment));
    expect(atts.map((x) => x?.sequence)).toEqual([1n, 2n]);
    expect(atts[0]?.gid).toEqual(client.gid);
  });

  test("the client declares an SC token with the service's type and hash", () => {
    const { router, a } = setup();
    createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    const token = [...router.tokens].map((t) => t.keyexpr).find((k) => k.includes("/SC/"));
    expect(token).toContain(`/SC/%/%/c/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}/::,10:,:,:,,`);
  });

  test("no server in the graph: the call rejects at once with ServiceUnavailableError", async () => {
    const { a } = setup();
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    const started = Date.now();
    const err = await client.call({ a: 1, b: 2 }, { timeoutMs: 5000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableError);
    expect(err).not.toBeInstanceOf(ServiceTimeoutError);
    expect((err as ServiceUnavailableError).service).toBe("/add_two_ints");
    expect(Date.now() - started).toBeLessThan(500);
  });

  test("a server in the graph whose query completes with no reply: ServiceUnavailableError", async () => {
    const { router, a } = setup();
    router.connect().declareToken(`@ros2_lv/0/${"99".padEnd(32, "0")}/0/1/SS/%/%/server/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}/::,10:,:,:,,`);
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    const started = Date.now();
    await expect(client.call({ a: 1, b: 2 }, { timeoutMs: 5000 })).rejects.toBeInstanceOf(ServiceUnavailableError);
    expect(Date.now() - started).toBeLessThan(500);
  });

  test("a call succeeds once the server appears", async () => {
    const { router, a } = setup();
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    await expect(client.call({ a: 1, b: 2 })).rejects.toBeInstanceOf(ServiceUnavailableError);
    server(router);
    expect(await client.call({ a: 1, b: 2 })).toEqual({ sum: 3n });
  });

  test("a server that answers too late times out", async () => {
    const { router, a } = setup();
    server(router, { delayMs: 300 });
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    const started = Date.now();
    await expect(client.call({ a: 1, b: 2 }, { timeoutMs: 80 })).rejects.toThrow(/timeout 80 ms/);
    expect(Date.now() - started).toBeLessThan(250);
  });

  test("waitForService follows the graph", async () => {
    const { router, a } = setup();
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    expect(await client.waitForService(30)).toBe(false);
    const waiting = client.waitForService(2000);
    await tick();
    const s = router.connect();
    const zid = "99".padEnd(32, "0");
    s.declareToken(`@ros2_lv/0/${zid}/0/1/SS/%/%/server/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}/::,10:,:,:,,`);
    expect(await waiting).toBe(true);
    expect(client.serviceIsReady()).toBe(true);
  });

  test("an error reply becomes a ServiceError", async () => {
    const { router, a } = setup();
    a.get = () => Promise.resolve([{ keyexpr: KEY, kind: "err" as const, payload: new TextEncoder().encode("request refused") }]);
    router.connect().declareToken(`@ros2_lv/0/${"99".padEnd(32, "0")}/0/1/SS/%/%/server/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}/::,10:,:,:,,`);
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    await expect(client.call({}, { timeoutMs: 50 })).rejects.toThrow(ServiceError);
    await expect(client.call({}, { timeoutMs: 50 })).rejects.toThrow(/request refused/);
  });

  test("the router's timeout error reply becomes a ServiceTimeoutError", async () => {
    const { router, a } = setup();
    a.get = () => Promise.resolve([{ keyexpr: KEY, kind: "err" as const, payload: new TextEncoder().encode("Timeout") }]);
    router.connect().declareToken(`@ros2_lv/0/${"99".padEnd(32, "0")}/0/1/SS/%/%/server/%add_two_ints/example_interfaces::srv::dds_::AddTwoInts_/${SERVICE_HASH}/::,10:,:,:,,`);
    const client = createNode(a, { name: "c" }).createClient("/add_two_ints", "example_interfaces/srv/AddTwoInts");
    await expect(client.call({}, { timeoutMs: 50 })).rejects.toThrow(ServiceTimeoutError);
  });
});
