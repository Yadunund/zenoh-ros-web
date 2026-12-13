// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The TypeScript Zenoh client's session against an in-process fake router that speaks the wire
// format through the same codec: handshake, routing of pushes, key-expression ids, reassembly of
// fragmented samples, liveliness, queries, sending large samples and lease supervision.

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FakeRouter } from "./fake-router.js";
import { keyExprIncludes } from "../../src/zenoh/keyexpr.js";
import {
  encodeInitSyn,
  encodeDeclare,
  encodeFragment,
  encodeKeepAlive,
  encodePush,
  encodeRequest,
  encodeResponse,
  encodeResponseFinal,
  keyExpr,
} from "../../src/zenoh/messages.js";
import { Session, type SessionOptions } from "../../src/zenoh/session.js";
import type { QueryReply } from "../../src/zenoh/index.js";

let router: FakeRouter;

interface OpenOptions {
  batchSize?: number;
  leaseMs?: number;
  patch?: number;
  sessionLeaseMs?: number;
  session?: SessionOptions;
}

async function connect(opts: OpenOptions = {}): Promise<{ session: Session; router: FakeRouter }> {
  const fake = new FakeRouter(opts);
  const p = Session.open("ws://router", { createSocket: () => fake, leaseMs: opts.sessionLeaseMs, ...opts.session });
  fake.connect();
  return { session: await p, router: fake };
}

async function open(opts: OpenOptions = {}): Promise<Session> {
  const c = await connect(opts);
  router = c.router;
  return c.session;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("the handshake offers QoS priority channels unless disabled", async () => {
  const zid = Uint8Array.from([1, 2, 3, 4]);
  await open({ session: { zid } });
  expect(router.sent[0]).toEqual(encodeInitSyn({ zid, qos: true, patch: true }));
  await open({ session: { zid, qos: false } });
  expect(router.sent[0]).toEqual(encodeInitSyn({ zid, qos: false, patch: true }));
});

test("the handshake negotiates the peer's batch size and lease", async () => {
  const s = await open({ batchSize: 8192, leaseMs: 30_000 });
  expect(router.binaryType).toBe("arraybuffer");
  expect(s.peer).toMatchObject({ batchSize: 8192, leaseMs: 30_000, patch: 1, qos: false });
  expect(s.isOpen).toBe(true);
});

test("a handshake that gets no reply times out", async () => {
  router = new FakeRouter();
  router.send = () => undefined;
  const p = Session.open("ws://router", { createSocket: () => router, connectTimeoutMs: 1000 });
  router.connect();
  const assertion = expect(p).rejects.toThrow("handshake timed out");
  await vi.advanceTimersByTimeAsync(1500);
  await assertion;
});

test("samples reach only the subscribers whose key expression includes the key", async () => {
  const s = await open();
  const a: string[] = [];
  const b: string[] = [];
  s.declareSubscriber("0/bench/image/**", (x) => a.push(x.keyexpr));
  s.declareSubscriber("0/bench/pointcloud/**", (x) => b.push(x.keyexpr));
  const declared = router.networkSent().filter((m) => m.kind === "declare");
  expect(declared).toHaveLength(2);
  router.push(undefined, encodePush(keyExpr("0/bench/image/T/H/_buf_cpu"), { kind: "put", payload: Uint8Array.from([1]) }));
  router.push(undefined, encodePush(keyExpr("0/bench/pointcloud/T/H"), { kind: "put", payload: Uint8Array.from([2]) }));
  router.push(undefined, encodePush(keyExpr("0/other/x"), { kind: "put", payload: Uint8Array.from([3]) }));
  expect(a).toEqual(["0/bench/image/T/H/_buf_cpu"]);
  expect(b).toEqual(["0/bench/pointcloud/T/H"]);
  expect(s.stats.pushesReceived).toBe(3);
});

test("a sample carries its payload, attachment and timestamp", async () => {
  const s = await open();
  const got: unknown[] = [];
  s.declareSubscriber("k/**", (x) => got.push(x));
  const attachment = Uint8Array.from([5, 5, 5]);
  router.push(undefined, encodePush(keyExpr("k/a"), { kind: "put", payload: Uint8Array.from([9, 8]), attachment, timestamp: { time: 5n, zid: Uint8Array.from([1]) } }));
  expect(got).toEqual([{ keyexpr: "k/a", kind: "put", payload: Uint8Array.from([9, 8]), attachment, timestamp: { time: 5n, zid: Uint8Array.from([1]) } }]);
});

test("undeclaring a subscriber stops delivery and tells the router", async () => {
  const s = await open();
  const got: string[] = [];
  const sub = s.declareSubscriber("k/**", (x) => got.push(x.keyexpr));
  sub.undeclare();
  router.push(undefined, encodePush(keyExpr("k/a"), { kind: "put", payload: Uint8Array.from([1]) }));
  expect(got).toEqual([]);
  expect(router.networkSent().map((m) => (m.kind === "declare" ? m.body.kind : m.kind))).toEqual(["subscriber", "undeclare-subscriber"]);
});

test("key-expression ids declared by the router resolve pushes that use them", async () => {
  const s = await open();
  const got: string[] = [];
  s.declareSubscriber("0/bench/**", (x) => got.push(x.keyexpr));
  router.push(undefined, encodeDeclare({ kind: "keyexpr", id: 12, wireExpr: keyExpr("0/bench/image") }));
  router.push(undefined, encodePush({ scope: 12, suffix: "/_buf_cpu", senderMapping: true }, { kind: "put", payload: Uint8Array.from([1]) }));
  router.push(undefined, encodePush({ scope: 12, suffix: "", senderMapping: true }, { kind: "put", payload: Uint8Array.from([2]) }));
  expect(got).toEqual(["0/bench/image/_buf_cpu", "0/bench/image"]);
  router.push(undefined, encodeDeclare({ kind: "undeclare-keyexpr", id: 12 }));
  router.push(undefined, encodePush({ scope: 12, suffix: "", senderMapping: true }, { kind: "put", payload: Uint8Array.from([3]) }));
  expect(got).toHaveLength(2);
});

test("key-expression ids this session declared resolve requests and pushes the router sends with them", async () => {
  const s = await open();
  const pub = s.declarePublisher("k/x");
  const queries: string[] = [];
  s.declareQueryable("k/x/@adv/pub/z/1/_", (q) => {
    queries.push(q.keyexpr);
    q.finish();
  });
  const got: string[] = [];
  s.declareSubscriber("k/x/**", (x) => got.push(x.keyexpr));
  router.push(undefined, encodeRequest({ id: 9, wireExpr: { scope: pub.id, suffix: "/@adv/**", senderMapping: false } }));
  router.push(undefined, encodePush({ scope: pub.id, suffix: "/y", senderMapping: false }, { kind: "put", payload: Uint8Array.from([1]) }));
  expect(queries).toEqual(["k/x/@adv/**"]);
  expect(got).toEqual(["k/x/y"]);
});

test("a fragmented push is reassembled into one sample", async () => {
  const s = await open();
  const got: Uint8Array[] = [];
  s.declareSubscriber("0/bench/image/**", (x) => got.push(x.payload));
  const payload = Uint8Array.from({ length: 200_000 }, (_, i) => i % 253);
  const whole = encodePush(keyExpr("0/bench/image/T/H/_buf_cpu"), { kind: "put", payload });
  const chunk = 65_000;
  let sn = 500;
  for (let at = 0; at < whole.byteLength; at += chunk) {
    const end = Math.min(whole.byteLength, at + chunk);
    router.deliver(encodeFragment({ reliable: true, more: end < whole.byteLength, sn: sn++, first: at === 0, payload: whole.subarray(at, end) }));
  }
  expect(got).toHaveLength(1);
  expect(got[0]).toEqual(payload);
  expect(s.stats.fragmentsReceived).toBe(4);
  expect(s.stats.messagesReassembled).toBe(1);
});

test("a fragment sequence restarted by FIRST discards the unfinished message, and DROP discards it too", async () => {
  const s = await open();
  const got: Uint8Array[] = [];
  s.declareSubscriber("k/**", (x) => got.push(x.payload));
  const a = encodePush(keyExpr("k/a"), { kind: "put", payload: Uint8Array.from([1, 2, 3, 4, 5, 6]) });
  const b = encodePush(keyExpr("k/b"), { kind: "put", payload: Uint8Array.from([7, 8, 9]) });
  // The first message starts and is abandoned; a second one then arrives complete.
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 1, first: true, payload: a.subarray(0, 4) }));
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 2, first: true, payload: b.subarray(0, 3) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 3, payload: b.subarray(3) }));
  expect(got).toEqual([Uint8Array.from([7, 8, 9])]);
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 4, first: true, payload: a.subarray(0, 4) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 5, drop: true, payload: new Uint8Array(0) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 6, payload: a.subarray(4) }));
  expect(got).toHaveLength(1);
});

test("a reply that arrives in fragments is delivered whole and aligned", async () => {
  const s = await open();
  const p = s.get("big/map", { timeoutMs: 2000 });
  const req = router.networkSent().find((m) => m.kind === "request");
  const id = req && req.kind === "request" ? req.id : -1;
  const payload = Uint8Array.from({ length: 200_000 }, (_, i) => i % 251);
  const whole = encodeResponse({ requestId: id, wireExpr: keyExpr("big/map"), body: { kind: "put", payload } });
  const chunk = 65_000;
  let sn = 700;
  for (let at = 0; at < whole.byteLength; at += chunk) {
    const end = Math.min(whole.byteLength, at + chunk);
    router.deliver(encodeFragment({ reliable: true, more: end < whole.byteLength, sn: sn++, first: at === 0, payload: whole.subarray(at, end) }));
  }
  router.push(undefined, encodeResponseFinal(id));
  const replies = await p;
  expect(replies).toHaveLength(1);
  expect(replies[0]?.payload).toEqual(payload);
  expect((replies[0]?.payload.byteOffset ?? 0) % 8).toBe(4);
  expect(s.stats.payloadsRealigned).toBe(0);
});

test("a reply whose fragments stop ends its query with a truncated reply at once", async () => {
  const warnings: string[] = [];
  const s = await open({ session: { onWarning: (m) => warnings.push(m) } });
  const p = s.get("big/map", { timeoutMs: 10_000 });
  const req = router.networkSent().find((m) => m.kind === "request");
  const id = req && req.kind === "request" ? req.id : -1;
  const whole = encodeResponse({ requestId: id, wireExpr: keyExpr("big/map"), body: { kind: "put", payload: new Uint8Array(200_000) } });
  // The router sends the first two of four fragments and discards the rest of the reply.
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 800, first: true, payload: whole.subarray(0, 65_000) }));
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 801, payload: whole.subarray(65_000, 130_000) }));
  let settled = false;
  void p.then(() => (settled = true));
  await vi.advanceTimersByTimeAsync(1500);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1500);
  const replies = await p;
  expect(replies).toHaveLength(1);
  expect(replies[0]).toMatchObject({ kind: "err", truncated: true });
  expect(new TextDecoder().decode(replies[0]?.payload)).toContain("130000 bytes");
  expect(s.stats.reassembliesAbandoned).toBe(1);
  expect(warnings.some((w) => w.includes("unfinished reply"))).toBe(true);
  // The query is over: a final response that arrives later changes nothing.
  router.push(undefined, encodeResponseFinal(id));
});

test("with idleTimeoutMs a query whose replies stop without a final response ends early; without it, at its timeout", async () => {
  const s = await open();
  const ask = (opts: { idleTimeoutMs?: number }): { replies: () => QueryReply[] | undefined; reply: () => void } => {
    let got: QueryReply[] | undefined;
    void s.get("some/key", { timeoutMs: 10_000, ...opts }).then((r) => (got = r));
    const req = router.networkSent().filter((m) => m.kind === "request").at(-1);
    const id = req && req.kind === "request" ? req.id : -1;
    return { replies: () => got, reply: () => router.push(undefined, encodeResponse({ requestId: id, wireExpr: keyExpr("some/key"), body: { kind: "put", payload: new Uint8Array(8) } })) };
  };
  const silent = ask({ idleTimeoutMs: 1000 });
  const patient = ask({});
  // Nothing answered yet: a slow queryable is not cut short.
  await vi.advanceTimersByTimeAsync(3000);
  expect(silent.replies()).toBeUndefined();
  for (let i = 0; i < 3; i++) {
    silent.reply();
    patient.reply();
    await vi.advanceTimersByTimeAsync(800);
    expect(silent.replies()).toBeUndefined();
  }
  await vi.advanceTimersByTimeAsync(600);
  expect(silent.replies()?.map((r) => r.kind)).toEqual(["put", "put", "put", "err"]);
  expect(silent.replies()?.at(-1)?.truncated).toBe(true);
  expect(patient.replies()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(5000);
  expect(patient.replies()).toHaveLength(3);
});

test("a fragmented push that stops is discarded after the fragment timeout without ending any query", async () => {
  const s = await open({ session: { fragmentTimeoutMs: 1000 } });
  const got: Uint8Array[] = [];
  s.declareSubscriber("k/**", (x) => got.push(x.payload));
  const a = encodePush(keyExpr("k/a"), { kind: "put", payload: new Uint8Array(100) });
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 900, first: true, payload: a.subarray(0, 40) }));
  await vi.advanceTimersByTimeAsync(1500);
  expect(s.stats.reassembliesAbandoned).toBe(1);
  expect(got).toHaveLength(0);
});

test("a batch that does not decode is counted and skipped", async () => {
  const warnings: string[] = [];
  router = new FakeRouter();
  const p = Session.open("ws://router", { createSocket: () => router, onWarning: (m) => warnings.push(m) });
  router.connect();
  const s = await p;
  router.deliver(Uint8Array.from([0x0a, 0xff]));
  expect(s.stats.decodeErrors).toBe(1);
  expect(warnings).toHaveLength(1);
  expect(s.isOpen).toBe(true);
});

test("liveliness tokens are declared and undeclared with the right messages", async () => {
  const s = await open();
  const t = s.declareToken("@ros2_lv/0/aa/0/1/MS/%/%/n/%t/T/H/q");
  t.undeclare();
  const kinds = router.networkSent().map((m) => (m.kind === "declare" ? m.body.kind : m.kind));
  expect(kinds).toEqual(["token", "undeclare-token"]);
});

test("a liveliness query resolves with the answered tokens when the final declare arrives", async () => {
  const s = await open();
  const p = s.livelinessGet("@ros2_lv/**", 5000);
  const interest = router.networkSent().find((m) => m.kind === "interest");
  expect(interest).toMatchObject({ kind: "interest", mode: 1, wireExpr: { suffix: "@ros2_lv/**" } });
  const id = interest && interest.kind === "interest" ? interest.id : -1;
  router.push(
    undefined,
    encodeDeclare({ kind: "token", id: 1, wireExpr: keyExpr("@ros2_lv/0/aa/0/1/NN/%/%/a") }, id),
    encodeDeclare({ kind: "token", id: 2, wireExpr: keyExpr("@ros2_lv/0/bb/0/1/NN/%/%/b") }, id),
    encodeDeclare({ kind: "final" }, id),
  );
  expect(await p).toEqual(["@ros2_lv/0/aa/0/1/NN/%/%/a", "@ros2_lv/0/bb/0/1/NN/%/%/b"]);
});

test("a liveliness query that never gets its final declare resolves at the timeout", async () => {
  const s = await open();
  const p = s.livelinessGet("@ros2_lv/**", 1000);
  await vi.advanceTimersByTimeAsync(1100);
  expect(await p).toEqual([]);
});

test("a liveliness subscription reports tokens appearing and disappearing", async () => {
  const s = await open();
  const events: string[] = [];
  s.livelinessSubscribe("@ros2_lv/0/**", (e) => events.push(`${e.kind} ${e.keyexpr}`));
  const interest = router.networkSent().find((m) => m.kind === "interest");
  const id = interest && interest.kind === "interest" ? interest.id : -1;
  router.push(
    undefined,
    encodeDeclare({ kind: "token", id: 1, wireExpr: keyExpr("@ros2_lv/0/aa/0/1/NN/%/%/a") }, id),
    encodeDeclare({ kind: "final" }, id),
  );
  router.push(undefined, encodeDeclare({ kind: "token", id: 2, wireExpr: keyExpr("@ros2_lv/0/bb/0/1/NN/%/%/b") }));
  router.push(undefined, encodeDeclare({ kind: "token", id: 3, wireExpr: keyExpr("@other/x") }));
  router.push(undefined, encodeDeclare({ kind: "undeclare-token", id: 1, wireExpr: keyExpr("") }));
  expect(events).toEqual([
    "alive @ros2_lv/0/aa/0/1/NN/%/%/a",
    "alive @ros2_lv/0/bb/0/1/NN/%/%/b",
    "dropped @ros2_lv/0/aa/0/1/NN/%/%/a",
  ]);
});

test("a query collects replies until the final response", async () => {
  const s = await open();
  const p = s.get("svc/add", { parameters: "x=1", payload: Uint8Array.from([1, 2]), timeoutMs: 2000 });
  const req = router.networkSent().find((m) => m.kind === "request");
  expect(req).toMatchObject({ kind: "request", wireExpr: { suffix: "svc/add" }, timeoutMs: 2000, query: { parameters: "x=1" } });
  const id = req && req.kind === "request" ? req.id : -1;
  router.push(
    undefined,
    encodeResponse({ requestId: id, wireExpr: keyExpr("svc/add"), body: { kind: "put", payload: Uint8Array.from([3]), attachment: Uint8Array.from([4]) } }),
    encodeResponse({ requestId: id, wireExpr: keyExpr("svc/add"), body: { kind: "err", payload: Uint8Array.from([5]) } }),
    encodeResponseFinal(id),
  );
  expect(await p).toEqual([
    { keyexpr: "svc/add", kind: "put", payload: Uint8Array.from([3]), attachment: Uint8Array.from([4]) },
    { keyexpr: "svc/add", kind: "err", payload: Uint8Array.from([5]) },
  ]);
});

test("a sample that fits a batch is sent in one frame and a larger one is fragmented", async () => {
  const s = await open({ batchSize: 1000 });
  s.put("k/small", Uint8Array.from([1, 2, 3]));
  expect(router.batches().at(-1)?.[0]?.kind).toBe("frame");
  const before = router.sent.length;
  const payload = Uint8Array.from({ length: 5000 }, (_, i) => i % 199);
  s.put("k/big", payload);
  const fragments = router.batches().slice(before);
  expect(fragments.length).toBeGreaterThan(5);
  for (const f of fragments) expect(f[0]?.kind).toBe("fragment");
  for (const b of router.sent.slice(before)) expect(b.byteLength).toBeLessThanOrEqual(1000);
  // Feeding the fragments to a second session reassembles the original sample.
  const peer = await connect();
  const got: Uint8Array[] = [];
  peer.session.declareSubscriber("k/**", (x) => got.push(x.payload));
  for (const b of router.sent.slice(before)) peer.router.deliver(b);
  expect(got).toEqual([payload]);
});

test("the session sends keep-alives and closes when the router goes silent past its lease", async () => {
  const s = await open({ leaseMs: 4000, sessionLeaseMs: 2000, session: { reconnect: false } });
  const closed: string[] = [];
  s.onClose((r) => closed.push(r));
  await vi.advanceTimersByTimeAsync(1200);
  expect(router.sent.filter((b) => b.byteLength === 1 && b[0] === 0x04).length).toBeGreaterThanOrEqual(1);
  router.deliver(encodeKeepAlive());
  await vi.advanceTimersByTimeAsync(3000);
  expect(closed).toEqual([]);
  await vi.advanceTimersByTimeAsync(3000);
  expect(closed).toEqual(["router lease expired"]);
  expect(router.closed).toBe(true);
  expect(s.isOpen).toBe(false);
});

test("a publisher declares its key expression once and puts refer to the id", async () => {
  const s = await open();
  const pub = s.declarePublisher("0/chatter/T/H");
  expect(pub.put(Uint8Array.from([1, 2]), { attachment: Uint8Array.from([7]) })).toBe(true);
  const sent = router.networkSent();
  expect(sent[0]).toMatchObject({ kind: "declare", body: { kind: "keyexpr", id: pub.id, wireExpr: { suffix: "0/chatter/T/H" } } });
  expect(sent[1]).toMatchObject({
    kind: "push",
    wireExpr: { scope: pub.id, suffix: "", senderMapping: true },
    body: { kind: "put", payload: Uint8Array.from([1, 2]), attachment: Uint8Array.from([7]) },
  });
  pub.undeclare();
  expect(router.networkSent().at(-1)).toMatchObject({ kind: "declare", body: { kind: "undeclare-keyexpr", id: pub.id } });
});

test("a put with an attachment carries it on the wire", async () => {
  const s = await open();
  s.put("0/chatter/T/H", Uint8Array.from([5]), { attachment: Uint8Array.from([1, 2, 3]) });
  expect(router.networkSent().at(-1)).toMatchObject({ kind: "push", body: { kind: "put", attachment: Uint8Array.from([1, 2, 3]) } });
});

test("a query answered by two queryables gets one final response after both finish", async () => {
  const s = await open();
  const held: { finish(): void; reply(p: Uint8Array): void }[] = [];
  s.declareQueryable("svc/*", (q) => held.push(q));
  s.declareQueryable("svc/a", (q) => held.push(q));
  router.push(undefined, encodeRequest({ id: 4, wireExpr: keyExpr("svc/a") }));
  expect(held).toHaveLength(2);
  held[0]?.reply(Uint8Array.from([1]));
  held[0]?.finish();
  held[0]?.finish();
  const finals = (): number => router.networkSent().filter((m) => m.kind === "response-final").length;
  expect(finals()).toBe(0);
  held[1]?.finish();
  expect(finals()).toBe(1);
  expect(router.networkSent().filter((m) => m.kind === "response")).toHaveLength(1);
  // A query nobody matches is finished at once.
  router.push(undefined, encodeRequest({ id: 5, wireExpr: keyExpr("other/x") }));
  expect(finals()).toBe(2);
});

test("closing the session sends a Close and closes the socket", async () => {
  const s = await open();
  const reasons: string[] = [];
  s.onClose((r) => reasons.push(r));
  s.close();
  expect(router.sent.at(-1)).toEqual(Uint8Array.from([0x23, 0x00]));
  expect(router.closed).toBe(true);
  expect(reasons).toEqual(["closed by the application"]);
});

test("key-expression inclusion supports *, ** and $*", () => {
  expect(keyExprIncludes("a/b", "a/b")).toBe(true);
  expect(keyExprIncludes("a/*", "a/b")).toBe(true);
  expect(keyExprIncludes("a/*", "a/b/c")).toBe(false);
  expect(keyExprIncludes("a/**", "a")).toBe(true);
  expect(keyExprIncludes("a/**", "a/b/c/d")).toBe(true);
  expect(keyExprIncludes("**", "x/y")).toBe(true);
  expect(keyExprIncludes("a/**/z", "a/z")).toBe(true);
  expect(keyExprIncludes("a/**/z", "a/b/c/z")).toBe(true);
  expect(keyExprIncludes("a/**/z", "a/b/c")).toBe(false);
  expect(keyExprIncludes("a/b$*", "a/bcd")).toBe(true);
  expect(keyExprIncludes("a/$*d", "a/bcd")).toBe(true);
  expect(keyExprIncludes("a/b$*d", "a/bxd")).toBe(true);
  expect(keyExprIncludes("a/b$*d", "a/bx")).toBe(false);
  expect(keyExprIncludes("0/bench/image/**", "0/bench/image/sensor_msgs::msg::dds_::Image_/RIHS01_ab/_buf_cpu")).toBe(true);
  expect(keyExprIncludes("0/bench/image/**", "0/bench/pointcloud/x")).toBe(false);
});
