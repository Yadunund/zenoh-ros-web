// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { createContext, createNode, QoS } from "../../src/ros/index.js";
import { cacheKeyexpr } from "../../src/ros/transient-local.js";
import { MemoryRouter } from "./memory-transport.js";

const tick = (ms = 20): Promise<void> => new Promise((r) => setTimeout(r, ms));
const strings = (got: string[]) => (m: { data: string }) => got.push(m.data);

describe("transient local", () => {
  test("a late transient-local subscriber gets the cached samples, oldest first, then live ones once", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "p" }).createPublisher("/latched", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, depth: 2 } });
    for (const d of ["a", "b", "c"]) pub.publish({ data: d });
    const got: string[] = [];
    createNode(router.connect(), { name: "s" }).createSubscription("/latched", "std_msgs/msg/String", strings(got), { qos: { ...QoS.transientLocal, depth: 2 } });
    await tick();
    expect(got).toEqual(["b", "c"]);
    pub.publish({ data: "d" });
    await tick();
    expect(got).toEqual(["b", "c", "d"]);
  });

  test("the depth of the subscription bounds the history it asks for", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "p" }).createPublisher("/latched", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, depth: 5 } });
    for (const d of ["a", "b", "c", "d"]) pub.publish({ data: d });
    const got: string[] = [];
    createNode(router.connect(), { name: "s" }).createSubscription("/latched", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick();
    expect(got).toEqual(["d"]);
  });

  test("a volatile subscriber gets no history", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "p" }).createPublisher("/latched", "std_msgs/msg/String", { qos: QoS.transientLocal });
    pub.publish({ data: "old" });
    const got: string[] = [];
    createNode(router.connect(), { name: "s" }).createSubscription("/latched", "std_msgs/msg/String", strings(got));
    await tick();
    expect(got).toEqual([]);
  });

  test("a volatile publisher keeps nothing for a transient-local subscriber", async () => {
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "p" }).createPublisher("/v", "std_msgs/msg/String");
    pub.publish({ data: "old" });
    const got: string[] = [];
    createNode(router.connect(), { name: "s" }).createSubscription("/v", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick();
    expect(got).toEqual([]);
    expect(pub.transientLocal).toBe(false);
  });

  test("a publisher that appears after the subscriber is detected through its token and queried", async () => {
    const router = new MemoryRouter();
    const got: string[] = [];
    createNode(router.connect(), { name: "s" }).createSubscription("/early", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick();
    // The publisher publishes before any subscriber could have heard it: it has no subscriber link here, so only the cache has it.
    const late = router.connect();
    const node = createNode(late, { name: "p" });
    const pub = node.createPublisher("/early", "std_msgs/msg/String", { qos: QoS.transientLocal });
    await tick();
    expect(got).toEqual([]);
    pub.publish({ data: "one" });
    await tick();
    expect(got).toEqual(["one"]);
  });

  test("a sample seen live and again in a reply is delivered once", async () => {
    const router = new MemoryRouter();
    const pubTransport = router.connect();
    const pub = createNode(pubTransport, { name: "p" }).createPublisher("/dup", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, depth: 3 } });
    pub.publish({ data: "1" });
    const got: string[] = [];
    createNode(router.connect(), { name: "s" }).createSubscription("/dup", "std_msgs/msg/String", strings(got), { qos: { ...QoS.transientLocal, depth: 3 } });
    // Published while the history query is still in flight: seen live and present in the cache.
    pub.publish({ data: "2" });
    await tick();
    pub.publish({ data: "3" });
    await tick();
    expect(got).toEqual(["1", "2", "3"]);
  });

  test("the cache answers history queries on <key>/@adv/** with the newest _max samples on the topic key", async () => {
    const router = new MemoryRouter();
    const pubT = router.connect();
    const pub = createNode(pubT, { name: "p" }).createPublisher("/q", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, depth: 3 } });
    for (const d of ["a", "b", "c"]) pub.publish({ data: d });
    const asker = router.connect();
    const all = await asker.get(`${pub.keyexpr}/@adv/**`, { parameters: "_max=2", target: 1 });
    expect(all.map((r) => r.keyexpr)).toEqual([pub.keyexpr, pub.keyexpr]);
    expect(all.every((r) => r.attachment?.byteLength === 33)).toBe(true);
    expect(all).toHaveLength(2);
    expect(await asker.get(`${pub.keyexpr}/@adv/**`)).toHaveLength(3);
    const tokens = [...router.tokens].map((t) => t.keyexpr).filter((k) => k.includes("/@adv/"));
    expect(tokens).toEqual([cacheKeyexpr(pub.keyexpr, "00".repeat(15) + "01", Number(tokens[0]?.split("/").at(-2)))]);
    expect(tokens[0]?.endsWith("/_")).toBe(true);
  });

  test("closing the publisher withdraws its cache and token", () => {
    const router = new MemoryRouter();
    const node = createNode(router.connect(), { name: "p" });
    const pub = node.createPublisher("/x", "std_msgs/msg/String", { qos: QoS.transientLocal });
    expect([...router.tokens].some((t) => t.keyexpr.includes("/@adv/pub/"))).toBe(true);
    expect(router.queryables.size).toBe(1);
    pub.close();
    expect([...router.tokens].some((t) => t.keyexpr.includes("/@adv/"))).toBe(false);
    expect(router.queryables.size).toBe(0);
  });

  test("a failing history query is reported and live samples still flow", async () => {
    const router = new MemoryRouter();
    const sub = router.connect();
    const errors: string[] = [];
    const real = sub.get.bind(sub);
    sub.get = () => Promise.reject(new Error("link down"));
    const { createContext } = await import("../../src/ros/index.js");
    const node = createNode(createContext(sub, { onError: (e) => errors.push(e.message) }), { name: "s" });
    const got: string[] = [];
    node.createSubscription("/f", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick();
    expect(errors).toEqual(["link down"]);
    sub.get = real;
    const pub = createNode(router.connect(), { name: "p" }).createPublisher("/f", "std_msgs/msg/String", { qos: QoS.transientLocal });
    pub.publish({ data: "live" });
    await tick();
    expect(got).toEqual(["live"]);
  });

  test("the history queries of one transport run one at a time", async () => {
    const router = new MemoryRouter();
    const pubNode = createNode(router.connect(), { name: "p" });
    const topics = ["/m1", "/m2", "/m3"];
    for (const t of topics) pubNode.createPublisher(t, "std_msgs/msg/String", { qos: QoS.transientLocal }).publish({ data: t });
    const sub = router.connect();
    const real = sub.get.bind(sub);
    let running = 0;
    let most = 0;
    sub.get = async (key, opts) => {
      running++;
      most = Math.max(most, running);
      await tick(15);
      try {
        return await real(key, opts);
      } finally {
        running--;
      }
    };
    const got: string[] = [];
    const node = createNode(sub, { name: "s" });
    for (const t of topics) node.createSubscription(t, "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick(400);
    expect(got.sort()).toEqual(topics);
    expect(most).toBe(1);
  });

  test("a history reply that was cut off is asked for again", async () => {
    const router = new MemoryRouter();
    createNode(router.connect(), { name: "p" }).createPublisher("/cut", "std_msgs/msg/String", { qos: QoS.transientLocal }).publish({ data: "whole" });
    const sub = router.connect();
    const real = sub.get.bind(sub);
    let calls = 0;
    sub.get = async (key, opts) => {
      if (++calls <= 2) return [{ keyexpr: "", kind: "err", payload: new TextEncoder().encode("reply cut off"), truncated: true }];
      return real(key, opts);
    };
    const errors: string[] = [];
    const got: string[] = [];
    createNode(createContext(sub, { onError: (e) => errors.push(e.message) }), { name: "s" }).createSubscription("/cut", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick(900);
    expect(got).toEqual(["whole"]);
    expect(errors).toEqual([]);
    expect(calls).toBeGreaterThan(1);
  });

  test("a history reply that is always cut off is reported after a few attempts", async () => {
    const router = new MemoryRouter();
    const sub = router.connect();
    let calls = 0;
    sub.get = async () => {
      calls++;
      return [{ keyexpr: "", kind: "err", payload: new TextEncoder().encode("reply cut off"), truncated: true }];
    };
    const errors: string[] = [];
    createNode(createContext(sub, { onError: (e) => errors.push(e.message) }), { name: "s" }).createSubscription("/never", "std_msgs/msg/String", strings([]), { qos: QoS.transientLocal });
    await tick(2500);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toContain("reply cut off");
    expect(calls).toBeGreaterThanOrEqual(3);
  });

  test("a publisher alive at subscription time is asked once, by the wildcard query", async () => {
    const router = new MemoryRouter();
    createNode(router.connect(), { name: "p" }).createPublisher("/once", "std_msgs/msg/String", { qos: QoS.transientLocal }).publish({ data: "x" });
    const sub = router.connect();
    const real = sub.get.bind(sub);
    const keys: string[] = [];
    sub.get = (key, opts) => {
      keys.push(key);
      return real(key, opts);
    };
    const got: string[] = [];
    createNode(sub, { name: "s" }).createSubscription("/once", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick(100);
    expect(got).toEqual(["x"]);
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/\/@adv\/\*\*$/);
  });

  test("when the wildcard query gets no reply, the caches alive now are asked one by one", async () => {
    const router = new MemoryRouter();
    createNode(router.connect(), { name: "p" }).createPublisher("/late", "std_msgs/msg/String", { qos: QoS.transientLocal }).publish({ data: "y" });
    const sub = router.connect();
    const real = sub.get.bind(sub);
    let calls = 0;
    sub.get = (key, opts) => (++calls === 1 ? Promise.resolve([]) : real(key, opts));
    const got: string[] = [];
    createNode(sub, { name: "s" }).createSubscription("/late", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick(100);
    expect(got).toEqual(["y"]);
    expect(calls).toBe(2);
  });
});
