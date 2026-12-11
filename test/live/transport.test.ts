// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Live tier: the zenoh layer against a real rmw_zenohd and rclcpp demo nodes. Skipped when the ROS
// installation is missing.

import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createCodecs, standardRegistry, typeHash } from "../../src/cdr/index.js";
import { Session, type ConnectionEvent, type Sample } from "../../src/zenoh/index.js";
import { benchBinary, LIVE_AVAILABLE, LiveEnv, until } from "./harness.js";

const registry = standardRegistry();
const codecs = createCodecs(registry);
const STRING_KEY = `0/chatter/example_interfaces::msg::dds_::String_/${typeHash(registry, "example_interfaces/msg/String")}`;

/** rmw_zenoh's 33-byte attachment: sequence number, source timestamp (ns), then the GID length and GID. */
function rmwAttachment(seq: bigint, timestampNs: bigint, gid: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + 8 + 1 + gid.byteLength);
  const v = new DataView(out.buffer);
  v.setBigInt64(0, seq, true);
  v.setBigInt64(8, timestampNs, true);
  out[16] = gid.byteLength;
  out.set(gid, 17);
  return out;
}

function open(env: LiveEnv, opts: Parameters<typeof Session.open>[1] = {}): Promise<Session> {
  return Session.open(env.wsUrl, { onWarning: (m) => console.warn("zenoh warning:", m), ...opts });
}

describe.skipIf(!LIVE_AVAILABLE)("live: zenoh layer against rmw_zenohd", () => {
  let env: LiveEnv;
  const sessions: Session[] = [];

  async function session(opts: Parameters<typeof Session.open>[1] = {}): Promise<Session> {
    const s = await open(env, opts);
    sessions.push(s);
    return s;
  }

  beforeAll(async () => {
    env = await LiveEnv.start();
  });

  afterAll(async () => {
    for (const s of sessions) s.close();
    await env.stop();
  });

  test("receives demo_nodes_cpp talker chatter and decodes it with the CDR layer (example_interfaces/String)", async () => {
    const talker = env.spawnRos("talker", "demo_nodes_cpp/talker");
    const s = await session();
    const got: Sample[] = [];
    s.declareSubscriber("0/chatter/**", (x) => got.push(x));
    await until("three chatter samples", () => got.length >= 3);
    for (const sample of got) {
      expect(sample.keyexpr).toBe(STRING_KEY);
      expect(sample.payload.byteOffset % 8).toBe(4);
      expect(sample.attachment?.byteLength).toBe(33);
      expect(codecs.decode<{ data: string }>("example_interfaces/msg/String", sample.payload).data).toMatch(/^Hello World: \d+$/);
    }
    await env.processes.stop(talker);
  });

  test("a sample we publish with an rmw_zenoh attachment reaches an rclcpp listener", async () => {
    const listener = env.spawnRos("listener", "demo_nodes_cpp/listener");
    const s = await session();
    // The listener's subscription token shows the listener is up and subscribed.
    let subscribed = false;
    s.livelinessSubscribe("@ros2_lv/0/*/*/*/MS/%/%/*/%chatter/**", (e) => {
      if (e.kind === "alive") subscribed = true;
    });
    await until("the listener's subscription token", () => subscribed);
    const gid = crypto.getRandomValues(new Uint8Array(16));
    const publisher = s.declarePublisher(STRING_KEY);
    const message = codecs.encode("example_interfaces/msg/String", { data: "from the browser layer" });
    let seq = 1n;
    await until(
      "the listener to hear the message",
      () => {
        publisher.put(message, { attachment: rmwAttachment(seq++, BigInt(Date.now()) * 1_000_000n, gid) });
        return env.log(listener).includes("I heard: [from the browser layer]");
      },
      20_000,
    );
    await env.processes.stop(listener);
  });

  test("a query round trip between two sessions carries parameters, payload and attachment both ways", async () => {
    const server = await session();
    const client = await session();
    server.declareQueryable("live/svc/**", (q) => {
      q.reply(Uint8Array.from([...(q.payload ?? []), 255]), { attachment: Uint8Array.from([9, 8, 7]) });
      q.reply(new TextEncoder().encode(q.parameters), { keyexpr: "live/svc/params" });
      q.finish();
    });
    // The declaration reaches the router before the query because both travel over the same ordered link
    // pair only once the router has processed it; wait for it to answer.
    let replies: Awaited<ReturnType<Session["get"]>> = [];
    await until("the queryable to answer", async () => {
      replies = await client.get("live/svc/add", { parameters: "a=1", payload: Uint8Array.from([1, 2, 3]), attachment: Uint8Array.from([4]), timeoutMs: 2000 });
      return replies.length > 0;
    });
    expect(replies).toHaveLength(2);
    const [first, second] = replies;
    expect(first?.keyexpr).toBe("live/svc/add");
    expect(Array.from(first?.payload ?? [])).toEqual([1, 2, 3, 255]);
    expect(Array.from(first?.attachment ?? [])).toEqual([9, 8, 7]);
    expect(second?.keyexpr).toBe("live/svc/params");
    expect(new TextDecoder().decode(second?.payload)).toBe("a=1");
  });

  test("the router answers queries on its admin space", async () => {
    const s = await session();
    const replies = await s.get("@/*/router", { timeoutMs: 3000 });
    expect(replies.length).toBeGreaterThan(0);
    const first = replies[0];
    expect(first?.keyexpr).toMatch(/^@\/[0-9a-f]+\/router$/);
    expect(JSON.parse(new TextDecoder().decode(first?.payload)).zid).toBeDefined();
  });

  test("a 4 MB sample is fragmented by the sender and reassembled by the receiver, aligned", async () => {
    const sender = await session();
    const receiver = await session();
    const size = 4 * 1024 * 1024;
    const body = new Uint8Array(size);
    for (let i = 0; i < size; i++) body[i] = (i * 31 + (i >> 8)) & 0xff;
    const got: Sample[] = [];
    receiver.declareSubscriber("live/big/**", (x) => got.push(x));
    const attachment = Uint8Array.from({ length: 33 }, (_, i) => i);
    await until(
      "the 4 MB sample to arrive",
      () => {
        sender.put("live/big/blob", body, { attachment });
        return got.length > 0;
      },
      20_000,
    );
    const sample = got[0] as Sample;
    expect(sample.payload.byteLength).toBe(size);
    expect(sample.payload.byteOffset % 8).toBe(4);
    expect(Buffer.compare(sample.payload, body)).toBe(0);
    expect(Array.from(sample.attachment ?? [])).toEqual(Array.from(attachment));
    expect(receiver.stats.messagesReassembled).toBeGreaterThanOrEqual(1);
    expect(receiver.stats.fragmentsReceived).toBeGreaterThan(size / 65_535);
    expect(sender.stats.batchesSent).toBeGreaterThan(size / 65_535);
  });

  test.skipIf(!existsSync(benchBinary("big_publisher")))("a 4 MB message published by an rclcpp node arrives reassembled and decodes with zero-copy fields", async () => {
    const size = 4 * 1024 * 1024;
    const publisher = env.spawnBench("big-publisher", "big_publisher", [String(size)]);
    const s = await session();
    const got: Sample[] = [];
    s.declareSubscriber("0/live_big/**", (x) => got.push(x));
    await until("a 4 MB sample", () => got.length >= 2, 30_000);
    const sample = got[1] as Sample;
    expect(sample.keyexpr.endsWith("/_buf_cpu")).toBe(true);
    expect(sample.attachment?.byteLength).toBe(33);
    expect(sample.payload.byteOffset % 8).toBe(4);
    const msg = codecs.decode<{ data: Uint8Array }>("std_msgs/msg/UInt8MultiArray", sample.payload);
    expect(msg.data.byteLength).toBe(size);
    expect(msg.data.buffer).toBe(sample.payload.buffer);
    for (const i of [0, 1, 255, 256, 65_535, 65_536, size - 1]) expect(msg.data[i]).toBe((i * 31 + (i >> 8)) & 0xff);
    expect(s.stats.messagesReassembled).toBeGreaterThanOrEqual(2);
    await env.processes.stop(publisher);
  });

  test("liveliness tokens appear and disappear for a liveliness subscriber and a liveliness query", async () => {
    const owner = await session();
    const watcher = await session();
    const events: string[] = [];
    watcher.livelinessSubscribe("live/token/**", (e) => events.push(`${e.kind} ${e.keyexpr}`), false);
    const token = owner.declareToken("live/token/a");
    await until("the token to appear", () => events.includes("alive live/token/a"));
    expect(await watcher.livelinessGet("live/token/**")).toEqual(["live/token/a"]);
    token.undeclare();
    await until("the token to disappear", () => events.includes("dropped live/token/a"));
    expect(await watcher.livelinessGet("live/token/**", 1500)).toEqual([]);
  });

  test("the router's liveliness tokens list the ROS graph", async () => {
    const talker = env.spawnRos("talker-graph", "demo_nodes_cpp/talker");
    const s = await session();
    let tokens: string[] = [];
    await until("the talker's tokens", async () => {
      tokens = await s.livelinessGet("@ros2_lv/**");
      return tokens.some((t) => t.includes("/MP/") && t.includes("%chatter"));
    });
    expect(tokens.some((t) => t.includes("/NN/") && t.endsWith("/talker"))).toBe(true);
    await env.processes.stop(talker);
  });

  test("after a router restart the session reconnects and every declaration works again", async () => {
    const talker = env.spawnRos("talker-reconnect", "demo_nodes_cpp/talker");
    const events: ConnectionEvent[] = [];
    const sub = await session({ reconnect: { initialDelayMs: 100, maxDelayMs: 500 } });
    sub.onState((e) => events.push(e));
    const peer = await session({ reconnect: { initialDelayMs: 100, maxDelayMs: 500 } });

    const chatter: Sample[] = [];
    sub.declareSubscriber("0/chatter/**", (x) => chatter.push(x));
    const pings: string[] = [];
    sub.declareSubscriber("live/ping/**", (x) => pings.push(new TextDecoder().decode(x.payload)));
    const queries: string[] = [];
    sub.declareQueryable("live/rq/**", (q) => {
      queries.push(q.parameters);
      q.reply(Uint8Array.from([1]));
      q.finish();
    });
    sub.declareToken("live/rtoken/sub");
    const tokenEvents: string[] = [];
    peer.livelinessSubscribe("live/rtoken/**", (e) => tokenEvents.push(`${e.kind} ${e.keyexpr}`));
    const pinger = peer.declarePublisher("live/ping/x");
    let n = 0;
    const timer = setInterval(() => pinger.put(new TextEncoder().encode(`ping ${n++}`)), 20);
    try {
      await until("chatter before the restart", () => chatter.length >= 2);
      await until("pings before the restart", () => pings.length >= 2);
      await until("the token before the restart", () => tokenEvents.includes("alive live/rtoken/sub"));

      await env.stopRouter();
      await until("the session to notice", () => sub.state === "reconnecting", 15_000);
      const chatterBefore = chatter.length;
      const pingsBefore = pings.length;
      await env.startRouter();
      await until("the session to reopen", () => sub.state === "open" && peer.state === "open", 30_000);

      expect(events[0]?.state).toBe("reconnecting");
      expect(events.at(-1)?.state).toBe("open");
      expect(events.every((e) => e.state === "reconnecting" || e.state === "open")).toBe(true);
      expect(sub.stats.reconnects).toBe(1);

      // Subscriptions deliver again, from the page-side publisher (re-declared key expression id) and the talker.
      await until("pings after the restart", () => pings.length > pingsBefore + 2, 20_000);
      await until("chatter after the restart (the talker reconnects too)", () => chatter.length > chatterBefore, 30_000);
      // The queryable answers again.
      let replies: Awaited<ReturnType<Session["get"]>> = [];
      await until("the queryable to answer again", async () => {
        replies = await peer.get("live/rq/x", { parameters: "after", timeoutMs: 2000 }).catch(() => []);
        return replies.length > 0;
      });
      expect(queries).toContain("after");
      expect(replies).toHaveLength(1);
      // The token is registered again, and the peer's liveliness subscription is consistent with it:
      // whichever session returned first, the events leave exactly one live token.
      await until("the token to be alive again", async () => (await peer.livelinessGet("live/rtoken/**", 1500).catch((): string[] => [])).includes("live/rtoken/sub"));
      await until("the liveliness subscription to settle", () => tokenEvents.at(-1) === "alive live/rtoken/sub");
      const alive = tokenEvents.filter((e) => e.startsWith("alive")).length;
      const dropped = tokenEvents.filter((e) => e.startsWith("dropped")).length;
      expect(alive - dropped).toBe(1);
    } finally {
      clearInterval(timer);
    }
    await env.processes.stop(talker);
  });
});
