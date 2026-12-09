// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Reconnection of the session against fake routers: backoff, connection-state events, and the
// re-registration of every live declaration on the new link.

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FakeRouter } from "./fake-router.js";
import { encodeDeclare, encodeFragment, encodeKeepAlive, encodePush, encodeRequest, keyExpr, type NetworkMessage } from "../../src/zenoh/messages.js";
import { Session, type SessionOptions } from "../../src/zenoh/session.js";
import type { ConnectionEvent } from "../../src/zenoh/transport.js";

interface Links {
  routers: FakeRouter[];
  /** Routers created from now on do not answer the handshake. */
  silent: boolean;
  /** Links that fail to open: the socket closes as soon as it connects. */
  refuse: boolean;
}

function links(): Links {
  return { routers: [], silent: false, refuse: false };
}

function createSocket(l: Links): () => FakeRouter {
  return () => {
    const r = new FakeRouter({ silent: l.silent, leaseMs: 60_000 });
    l.routers.push(r);
    queueMicrotask(() => (l.refuse ? r.drop() : r.connect()));
    return r;
  };
}

async function openSession(l: Links, opts: SessionOptions = {}): Promise<{ session: Session; events: ConnectionEvent[] }> {
  const session = await Session.open("ws://router", {
    createSocket: createSocket(l),
    reconnect: { initialDelayMs: 100, maxDelayMs: 800, factor: 2, jitter: 0 },
    connectTimeoutMs: 1000,
    ...opts,
  });
  const events: ConnectionEvent[] = [];
  session.onState((e) => events.push(e));
  return { session, events };
}

function declared(r: FakeRouter): string[] {
  return r.networkSent().map((m: NetworkMessage) => {
    if (m.kind === "declare") return m.body.kind === "final" ? "final" : `${m.body.kind} ${"wireExpr" in m.body && m.body.wireExpr ? m.body.wireExpr.suffix : ""}`.trim();
    if (m.kind === "interest") return `interest ${m.mode} ${m.wireExpr?.suffix ?? ""}`;
    return m.kind;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

test("a lost link is re-established and every live declaration is registered again", async () => {
  const l = links();
  const { session, events } = await openSession(l);
  const got: string[] = [];
  session.declareSubscriber("0/chatter/**", (s) => got.push(s.keyexpr));
  session.declareQueryable("svc/**", () => undefined, { complete: true });
  session.declareToken("@ros2_lv/0/aa/0/1/NN/%/%/n");
  const gone = session.declareToken("@ros2_lv/0/aa/0/2/NN/%/%/gone");
  gone.undeclare();
  const pub = session.declarePublisher("0/out/T/H");
  const dead = session.declarePublisher("0/dead/T/H");
  dead.undeclare();
  session.livelinessSubscribe("@ros2_lv/0/**", () => undefined);
  const first = l.routers[0] as FakeRouter;

  first.drop();
  expect(session.state).toBe("reconnecting");
  expect(events).toEqual([{ state: "reconnecting", reason: "link closed", attempt: 1, delayMs: 100 }]);
  await vi.advanceTimersByTimeAsync(100);
  expect(session.state).toBe("open");
  expect(events.at(-1)).toEqual({ state: "open" });
  expect(session.stats.reconnects).toBe(1);

  const second = l.routers[1] as FakeRouter;
  expect(declared(second)).toEqual([
    "keyexpr 0/out/T/H",
    "subscriber 0/chatter/**",
    "queryable svc/**",
    "token @ros2_lv/0/aa/0/1/NN/%/%/n",
    "interest 3 @ros2_lv/0/**",
  ]);
  const queryable = second.networkSent().find((m) => m.kind === "declare" && m.body.kind === "queryable");
  expect(queryable).toMatchObject({ body: { complete: true } });

  // The new link carries samples to the old subscriber and puts through the old publisher id.
  second.push(undefined, encodePush(keyExpr("0/chatter/x"), { kind: "put", payload: Uint8Array.from([1]) }));
  expect(got).toEqual(["0/chatter/x"]);
  expect(pub.put(Uint8Array.from([2]))).toBe(true);
  expect(second.networkSent().at(-1)).toMatchObject({ kind: "push", wireExpr: { scope: pub.id, suffix: "", senderMapping: true } });
});

test("keep-alives run on the new link and stop on the old one", async () => {
  const l = links();
  const { session, events } = await openSession(l, { leaseMs: 2000 });
  const first = l.routers[0] as FakeRouter;
  expect(session.isOpen).toBe(true);
  first.drop();
  await vi.advanceTimersByTimeAsync(100);
  const second = l.routers[1] as FakeRouter;
  const before = second.sent.length;
  await vi.advanceTimersByTimeAsync(1200);
  expect(second.sent.slice(before).filter((b) => b.byteLength === 1 && b[0] === 0x04).length).toBeGreaterThanOrEqual(1);
  expect(events.map((e) => e.state)).toEqual(["reconnecting", "open"]);
  // Nothing more is sent on the dead link.
  expect(first.sent.filter((b) => b.byteLength === 1 && b[0] === 0x04)).toHaveLength(0);
});

test("silence past the router's lease ends the link and starts reconnecting", async () => {
  const routers: FakeRouter[] = [];
  const session = await (async () => {
    const p = Session.open("ws://router", {
      createSocket: () => {
        const r = new FakeRouter({ leaseMs: 1000 });
        routers.push(r);
        queueMicrotask(() => r.connect());
        return r;
      },
      reconnect: { initialDelayMs: 100, jitter: 0 },
      connectTimeoutMs: 1000,
    });
    await vi.advanceTimersByTimeAsync(0);
    return p;
  })();
  const events: ConnectionEvent[] = [];
  session.onState((e) => events.push(e));
  await vi.advanceTimersByTimeAsync(1600);
  expect(events[0]).toMatchObject({ state: "reconnecting", reason: "router lease expired", attempt: 1 });
  expect(routers[0]?.closed).toBe(true);
  await vi.advanceTimersByTimeAsync(200);
  expect(session.state).toBe("open");
  session.close();
});

test("attempts back off exponentially up to the maximum and the first success resets the count", async () => {
  const l = links();
  const { session, events } = await openSession(l);
  l.routers[0]?.drop();
  l.refuse = true;
  const delays: number[] = [];
  session.onState((e) => e.state === "reconnecting" && delays.push(e.delayMs ?? -1));
  // Attempts are refused: 100, 200, 400, 800, 800.
  await vi.advanceTimersByTimeAsync(100 + 200 + 400 + 800 + 800 + 50);
  expect(events.filter((e) => e.state === "reconnecting").map((e) => e.delayMs)).toEqual([100, 200, 400, 800, 800, 800]);
  expect(events.filter((e) => e.state === "reconnecting").map((e) => e.attempt)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(events[1]?.reason).toBe("WebSocket closed during handshake");
  l.refuse = false;
  await vi.advanceTimersByTimeAsync(800);
  expect(session.state).toBe("open");
  l.routers.at(-1)?.drop();
  expect(events.at(-1)).toMatchObject({ state: "reconnecting", attempt: 1, delayMs: 100 });
  session.close();
});

test("a handshake that times out counts as a failed attempt", async () => {
  const l = links();
  const { session, events } = await openSession(l);
  l.silent = true;
  l.routers[0]?.drop();
  await vi.advanceTimersByTimeAsync(100 + 1000 + 10);
  expect(events.map((e) => e.state)).toEqual(["reconnecting", "reconnecting"]);
  expect(events[1]).toMatchObject({ reason: "handshake timed out", attempt: 2, delayMs: 200 });
  session.close();
});

test("the session closes after the maximum number of attempts", async () => {
  const l = links();
  const { session, events } = await openSession(l, { reconnect: { initialDelayMs: 100, jitter: 0, maxAttempts: 2 } });
  const closed: string[] = [];
  session.onClose((r) => closed.push(r));
  l.refuse = true;
  l.routers[0]?.drop();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.state).toBe("closed");
  expect(events.map((e) => e.state)).toEqual(["reconnecting", "reconnecting", "closed"]);
  expect(closed).toEqual(["WebSocket closed during handshake"]);
});

test("closing while reconnecting stops the attempts", async () => {
  const l = links();
  const { session, events } = await openSession(l);
  l.routers[0]?.drop();
  session.close();
  expect(session.state).toBe("closed");
  await vi.advanceTimersByTimeAsync(5000);
  expect(l.routers).toHaveLength(1);
  expect(events.map((e) => e.state)).toEqual(["reconnecting", "closed"]);
});

test("closing while a reconnect handshake is in flight ends the session without opening it", async () => {
  const l = links();
  const { session } = await openSession(l);
  l.silent = true;
  l.routers[0]?.drop();
  await vi.advanceTimersByTimeAsync(100);
  expect(l.routers).toHaveLength(2);
  session.close();
  await vi.advanceTimersByTimeAsync(5000);
  expect(session.state).toBe("closed");
  expect(l.routers[1]?.closed).toBe(true);
  expect(l.routers).toHaveLength(2);
});

test("queries in flight are rejected when the link is lost, and queries while down are refused", async () => {
  const l = links();
  const { session } = await openSession(l);
  const q = session.get("svc/x");
  const lq = session.livelinessGet("@ros2_lv/**");
  const failures = Promise.allSettled([q, lq]);
  l.routers[0]?.drop();
  const [a, b] = await failures;
  expect(a).toMatchObject({ status: "rejected" });
  expect(b).toMatchObject({ status: "rejected" });
  await expect(session.get("svc/x")).rejects.toThrow("not connected");
  await expect(session.livelinessGet("@ros2_lv/**")).rejects.toThrow("not connected");
  session.close();
});

test("samples put while the link is down are dropped and counted", async () => {
  const l = links();
  const { session } = await openSession(l);
  const pub = session.declarePublisher("k/p");
  l.routers[0]?.drop();
  expect(session.put("k/a", Uint8Array.from([1]))).toBe(false);
  expect(pub.put(Uint8Array.from([1]))).toBe(false);
  expect(session.stats.putsDropped).toBe(2);
  session.close();
});

test("declarations made while the link is down are registered when it returns", async () => {
  const l = links();
  const { session } = await openSession(l);
  l.routers[0]?.drop();
  const got: string[] = [];
  session.declareSubscriber("late/**", (s) => got.push(s.keyexpr));
  await vi.advanceTimersByTimeAsync(100);
  const second = l.routers[1] as FakeRouter;
  expect(declared(second)).toEqual(["subscriber late/**"]);
  second.push(undefined, encodePush(keyExpr("late/a"), { kind: "put", payload: Uint8Array.from([1]) }));
  expect(got).toEqual(["late/a"]);
  session.close();
});

test("events from a link that was replaced are ignored", async () => {
  const l = links();
  const { session } = await openSession(l);
  const got: string[] = [];
  session.declareSubscriber("k/**", (s) => got.push(s.keyexpr));
  const first = l.routers[0] as FakeRouter;
  first.drop();
  await vi.advanceTimersByTimeAsync(100);
  first.push(undefined, encodePush(keyExpr("k/stale"), { kind: "put", payload: Uint8Array.from([1]) }));
  first.drop();
  expect(session.state).toBe("open");
  expect(got).toEqual([]);
  session.close();
});

test("a query that a queryable has not finished is abandoned when the link is replaced", async () => {
  const l = links();
  const { session } = await openSession(l);
  let held: { reply: (p: Uint8Array) => void; finish: () => void } | undefined;
  session.declareQueryable("svc/**", (q) => {
    held = q;
  });
  const first = l.routers[0] as FakeRouter;
  const before = first.sent.length;
  first.push(undefined, encodeRequestFor("svc/a", 7));
  expect(held).toBeDefined();
  l.routers[0]?.drop();
  await vi.advanceTimersByTimeAsync(100);
  const second = l.routers[1] as FakeRouter;
  const sentBefore = second.sent.length;
  held?.reply(Uint8Array.from([1]));
  held?.finish();
  expect(second.sent.length).toBe(sentBefore);
  expect(first.sent.length).toBe(before);
  session.close();
});

test("liveliness subscriptions are resynchronised: new tokens alive, vanished tokens dropped, others silent", async () => {
  const l = links();
  const { session } = await openSession(l);
  const events: string[] = [];
  session.livelinessSubscribe("@ros2_lv/0/**", (e) => events.push(`${e.kind} ${e.keyexpr.split("/").pop()}`));
  const first = l.routers[0] as FakeRouter;
  const interest = first.networkSent().find((m) => m.kind === "interest");
  const id = interest?.kind === "interest" ? interest.id : -1;
  first.push(
    undefined,
    encodeDeclare({ kind: "token", id: 1, wireExpr: keyExpr("@ros2_lv/0/aa/0/1/NN/%/%/a") }, id),
    encodeDeclare({ kind: "token", id: 2, wireExpr: keyExpr("@ros2_lv/0/aa/0/2/NN/%/%/b") }, id),
    encodeDeclare({ kind: "final" }, id),
  );
  expect(events).toEqual(["alive a", "alive b"]);
  events.length = 0;

  first.drop();
  await vi.advanceTimersByTimeAsync(100);
  const second = l.routers[1] as FakeRouter;
  const again = second.networkSent().find((m) => m.kind === "interest");
  expect(again).toMatchObject({ kind: "interest", id, mode: 3 });
  // b vanished, a is still there, c is new.
  second.push(
    undefined,
    encodeDeclare({ kind: "token", id: 5, wireExpr: keyExpr("@ros2_lv/0/aa/0/1/NN/%/%/a") }, id),
    encodeDeclare({ kind: "token", id: 6, wireExpr: keyExpr("@ros2_lv/0/aa/0/3/NN/%/%/c") }, id),
    encodeDeclare({ kind: "final" }, id),
  );
  expect(events.sort()).toEqual(["alive c", "dropped b"]);
  // Later changes are reported once.
  events.length = 0;
  second.push(undefined, encodeDeclare({ kind: "undeclare-token", id: 6, wireExpr: keyExpr("") }));
  expect(events).toEqual(["dropped c"]);
  session.close();
});

function encodeRequestFor(key: string, id: number): Uint8Array {
  return encodeRequest({ id, wireExpr: keyExpr(key) });
}

test("a router that stops in the middle of a fragmented message and sends nothing else is reconnected", async () => {
  const l = links();
  const { session, events } = await openSession(l, { fragmentTimeoutMs: 1000 });
  const got: string[] = [];
  session.declareSubscriber("0/img/**", (s) => got.push(s.keyexpr));
  const first = l.routers[0] as FakeRouter;
  const whole = encodePush(keyExpr("0/img/a"), { kind: "put", payload: new Uint8Array(100) });
  first.deliver(encodeFragment({ reliable: true, more: true, sn: 900, first: true, payload: whole.subarray(0, 40) }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(session.stats.reassembliesAbandoned).toBe(1);
  expect(session.state).toBe("reconnecting");
  expect(events[0]).toMatchObject({ state: "reconnecting", delayMs: 100 });
  await vi.advanceTimersByTimeAsync(100);
  expect(session.state).toBe("open");
  const second = l.routers[1] as FakeRouter;
  expect(declared(second)).toContain("subscriber 0/img/**");
  second.push(undefined, encodePush(keyExpr("0/img/b"), { kind: "put", payload: Uint8Array.from([1]) }));
  expect(got).toEqual(["0/img/b"]);
});

test("a fragmented message that stops while the link still carries other traffic is only discarded", async () => {
  const l = links();
  const { session } = await openSession(l, { fragmentTimeoutMs: 1000 });
  const first = l.routers[0] as FakeRouter;
  const whole = encodePush(keyExpr("0/img/a"), { kind: "put", payload: new Uint8Array(100) });
  first.deliver(encodeFragment({ reliable: true, more: true, sn: 900, first: true, payload: whole.subarray(0, 40) }));
  await vi.advanceTimersByTimeAsync(500);
  first.deliver(encodeKeepAlive());
  await vi.advanceTimersByTimeAsync(700);
  expect(session.stats.reassembliesAbandoned).toBe(1);
  expect(session.state).toBe("open");
  expect(l.routers).toHaveLength(1);
});
