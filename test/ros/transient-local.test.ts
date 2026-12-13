// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { createContext, createNode, parseAttachment, QoS } from "../../src/ros/index.js";
import { cacheKeyexpr } from "../../src/ros/transient-local.js";
import type { QueryReply } from "../../src/zenoh/index.js";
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

  test("a history query that fails with the link is asked again when the link is back", async () => {
    const router = new MemoryRouter();
    createNode(router.connect(), { name: "p" }).createPublisher("/relink", "std_msgs/msg/String", { qos: QoS.transientLocal }).publish({ data: "kept" });
    const transport = router.connect();
    const real = transport.get.bind(transport);
    let queries = 0;
    transport.get = (key, opts) => {
      queries++;
      if (transport.state === "open" && queries > 1) return real(key, opts);
      transport.setState("reconnecting");
      return Promise.reject(new Error("link closed"));
    };
    const errors: string[] = [];
    const got: string[] = [];
    createNode(createContext(transport, { onError: (e) => errors.push(e.message) }), { name: "s" }).createSubscription("/relink", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
    await tick(1500);
    expect(queries).toBe(1);
    expect(got).toEqual([]);
    transport.setState("open");
    await tick(50);
    expect(got).toEqual(["kept"]);
    expect(errors).toEqual([]);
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
    await tick(2000);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("link down");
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

  describe("replies lost on the way", () => {
    const LETTERS = ["a", "b", "c", "d", "e", "f"];

    /** Subscribes to six latched samples through a transport whose `n`th history query returns `lose(replies, n)`. */
    async function receive(lose: (replies: QueryReply[], n: number) => QueryReply[], pubDepth = 6, subDepth = 10) {
      const router = new MemoryRouter();
      const pub = createNode(router.connect(), { name: "p" }).createPublisher("/lossy", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, depth: pubDepth } });
      for (const data of LETTERS) pub.publish({ data });
      const transport = router.connect();
      const real = transport.get.bind(transport);
      let queries = 0;
      transport.get = async (key, opts) => lose(await real(key, opts), ++queries);
      const errors: string[] = [];
      const got: string[] = [];
      createNode(createContext(transport, { onError: (e) => errors.push(e.message) }), { name: "s" }).createSubscription("/lossy", "std_msgs/msg/String", strings(got), { qos: { ...QoS.transientLocal, depth: subDepth } });
      await tick(2500);
      return { got, errors, queries };
    }
    const timeout: QueryReply = { keyexpr: "", kind: "err", payload: new TextEncoder().encode("Timeout") };

    test.each<[string, (r: QueryReply[]) => QueryReply[]]>([
      ["an error reply in place of some", (r) => [...r.slice(0, 2), timeout]],
      ["an error reply in place of all", () => [timeout]],
      ["a hole, with no error", (r) => r.filter((_, i) => i !== 3)],
      ["the oldest, with no error", (r) => r.slice(2)],
      ["the newest, with no error", (r) => r.slice(0, 4)],
      ["all of them, with no error", () => []],
    ])("%s: the history is asked for again and arrives whole and in order", async (_, lose) => {
      const { got, errors } = await receive((r, n) => (n === 1 ? lose(r) : r));
      expect(got).toEqual(LETTERS);
      expect(errors).toEqual([]);
    });

    test("a loss that repeats is reported once, and what arrived is delivered", async () => {
      const { got, errors, queries } = await receive((r) => r.filter((x) => parseAttachment(x.attachment)?.sequence !== 3n));
      expect(got).toEqual(["a", "b", "d", "e", "f"]);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("samples are missing");
      // One that brought samples, then three in a row that brought nothing new.
      expect(queries).toBe(4);
    });

    test("a lost answer to the question for the newest sample is not taken for an empty cache", async () => {
      const { got, errors } = await receive((r, n) => (n === 1 ? r.slice(0, 4) : n === 2 ? [] : r));
      expect(got).toEqual(LETTERS);
      expect(errors).toEqual([]);
    });

    test("attempts that each bring more are repeated until the history is whole", async () => {
      const { got, errors, queries } = await receive((r, n) => r.filter((_, i) => i % 5 === n % 5));
      expect(got).toEqual(LETTERS);
      expect(errors).toEqual([]);
      expect(queries).toBe(5);
    });

    test("a cache shallower than the subscription is complete with one query", async () => {
      const { got, errors, queries } = await receive((r) => r, 2);
      expect(got).toEqual(["e", "f"]);
      expect(errors).toEqual([]);
      expect(queries).toBe(1);
    });

    /** A subscriber that is up before its publisher, on a link that loses the live samples in `lost`. */
    async function live(lost: string[], durability: "transient_local" | "volatile", depth = 6) {
      const router = new MemoryRouter();
      const transport = router.connect();
      const real = transport.declareSubscriber.bind(transport);
      transport.declareSubscriber = (key, handler) => real(key, (s) => void (lost.includes(String(parseAttachment(s.attachment)?.sequence)) || handler(s)));
      const get = transport.get.bind(transport);
      let queries = 0;
      transport.get = (key, opts) => (queries++, get(key, opts));
      const errors: string[] = [];
      const got: string[] = [];
      createNode(createContext(transport, { onError: (e) => errors.push(e.message) }), { name: "s" }).createSubscription("/burst", "std_msgs/msg/String", strings(got), { qos: { ...QoS.transientLocal, depth } });
      const pub = createNode(router.connect(), { name: "p" }).createPublisher("/burst", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, durability, depth: 6 } });
      await tick(900);
      queries = 0;
      for (const data of LETTERS) pub.publish({ data });
      await tick(900);
      return { got, errors, queries };
    }

    test.each([[["3"]], [["1", "2"]], [["2", "3", "4", "5"]]])("live samples %j lost: the hole is filled from the cache, in order", async (lost) => {
      const { got, errors } = await live(lost, "transient_local");
      expect(got).toEqual(LETTERS);
      expect(errors).toEqual([]);
    });

    test("live samples of a volatile publisher that are lost stay lost, without errors or repeated queries", async () => {
      const { got, errors, queries } = await live(["2", "4"], "volatile");
      expect(got).toEqual(["a", "c", "e", "f"]);
      expect(errors).toEqual([]);
      expect(queries).toBeLessThanOrEqual(1);
    });

    test("with a depth of one, only the newest sample counts and a hole asks nothing", async () => {
      const { got, queries } = await live(["3"], "transient_local", 1);
      expect(got).toEqual(["a", "b", "d", "e", "f"]);
      expect(queries).toBe(0);
    });

    test("an empty cache is asked a bounded number of times, reports nothing and does not delay live samples", async () => {
      const router = new MemoryRouter();
      const pub = createNode(router.connect(), { name: "p" }).createPublisher("/empty", "std_msgs/msg/String", { qos: QoS.transientLocal });
      const transport = router.connect();
      const real = transport.get.bind(transport);
      let queries = 0;
      transport.get = (key, opts) => (queries++, real(key, opts));
      const errors: string[] = [];
      const got: string[] = [];
      createNode(createContext(transport, { onError: (e) => errors.push(e.message) }), { name: "s" }).createSubscription("/empty", "std_msgs/msg/String", strings(got), { qos: QoS.transientLocal });
      await tick(100);
      pub.publish({ data: "first" });
      expect(got).toEqual(["first"]);
      await tick(900);
      expect(got).toEqual(["first"]);
      expect(errors).toEqual([]);
      expect(queries).toBe(3);
    });
  });
});
