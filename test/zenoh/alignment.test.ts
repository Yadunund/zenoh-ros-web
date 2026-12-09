// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Payload alignment: every delivered sample payload sits at byteOffset % 8 === 4, so a CDR body is
// 8-byte aligned in memory and float64 arrays decode as views of the received buffer.

import { expect, test } from "vitest";
import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
import { FakeRouter } from "./fake-router.js";
import {
  encodeFragment,
  encodePush,
  encodeRequest,
  encodeResponse,
  encodeResponseFinal,
  keyExpr,
  payloadLocation,
} from "../../src/zenoh/messages.js";
import { Session, alignedPayload } from "../../src/zenoh/session.js";
import type { Sample } from "../../src/zenoh/transport.js";

const codecs = createCodecs(standardRegistry());

function jointState(n: number): Uint8Array {
  return codecs.encode("sensor_msgs/msg/JointState", {
    header: { stamp: { sec: 1, nanosec: 2 }, frame_id: "base" },
    name: ["a", "b", "c"],
    position: Float64Array.from({ length: n }, (_, i) => i + 0.5),
    velocity: [4],
    effort: [],
  });
}

async function open(): Promise<{ session: Session; router: FakeRouter }> {
  const router = new FakeRouter();
  const p = Session.open("ws://router", { createSocket: () => router, reconnect: false });
  router.connect();
  return { session: await p, router };
}

/** Hands the session a link message whose bytes sit in a buffer of their own, at offset 0. */
function deliverOwned(router: FakeRouter, batch: Uint8Array): ArrayBuffer {
  const buf = batch.buffer.slice(batch.byteOffset, batch.byteOffset + batch.byteLength) as ArrayBuffer;
  router.onmessage?.({ data: buf });
  return buf;
}

function frameOf(router: FakeRouter, ...messages: Uint8Array[]): Uint8Array {
  let captured: Uint8Array | undefined;
  const real = router.deliver.bind(router);
  router.deliver = (b) => {
    captured = b;
  };
  router.push(undefined, ...messages);
  router.deliver = real;
  return captured as Uint8Array;
}

test("alignedPayload keeps an aligned payload and copies any other to the aligned offset", () => {
  const buf = new ArrayBuffer(64);
  for (let at = 0; at < 16; at++) {
    const p = new Uint8Array(buf, at, 10);
    p.fill(7);
    let copied = 0;
    const out = alignedPayload(p, () => copied++);
    expect(out.byteOffset % 8).toBe(4);
    expect(Array.from(out)).toEqual(Array.from(p));
    if (at % 8 === 4) {
      expect(out).toBe(p);
      expect(copied).toBe(0);
    } else {
      expect(out.buffer).not.toBe(buf);
      expect(copied).toBe(1);
    }
  }
  const empty = new Uint8Array(new ArrayBuffer(8), 1, 0);
  expect(alignedPayload(empty)).toBe(empty);
});

test("a JointState received in a frame decodes into float64 views that share the received buffer", async () => {
  const { session, router } = await open();
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  const cdr = jointState(12);
  // The key length moves the payload through every alignment in the link message.
  for (let keyLen = 1; keyLen <= 24; keyLen++) {
    const key = "0/" + "k".repeat(keyLen);
    deliverOwned(router, frameOf(router, encodePush(keyExpr(key), { kind: "put", payload: cdr })));
  }
  expect(got).toHaveLength(24);
  for (const s of got) {
    expect(s.payload.byteOffset % 8).toBe(4);
    expect(Array.from(s.payload)).toEqual(Array.from(cdr));
    const msg = codecs.decode<{ position: Float64Array; name: string[] }>("sensor_msgs/msg/JointState", s.payload);
    expect(msg.position.buffer).toBe(s.payload.buffer);
    expect(msg.position[11]).toBe(11.5);
    expect(msg.name).toEqual(["a", "b", "c"]);
  }
  // A payload that already sits at the aligned offset is delivered as a view of the link message.
  expect(session.stats.payloadsRealigned).toBeLessThan(24);
  expect(session.stats.payloadsRealigned).toBeGreaterThan(0);
  session.close();
});

test("a payload already aligned in the link message is not copied", async () => {
  const { session, router } = await open();
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  let viewed = 0;
  for (let keyLen = 1; keyLen <= 24; keyLen++) {
    const frame = frameOf(router, encodePush(keyExpr("0/" + "k".repeat(keyLen)), { kind: "put", payload: Uint8Array.from([1, 2, 3, 4]) }));
    const buf = deliverOwned(router, frame);
    const s = got.at(-1) as Sample;
    if (s.payload.buffer === buf) viewed++;
  }
  expect(viewed).toBe(24 - session.stats.payloadsRealigned);
  expect(viewed).toBeGreaterThan(0);
  session.close();
});

test("a fragmented JointState is reassembled with its payload aligned and no extra copy", async () => {
  const { session, router } = await open();
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  const cdr = jointState(20_000);
  let sn = 1;
  for (let keyLen = 1; keyLen <= 16; keyLen++) {
    for (const attachment of [undefined, new Uint8Array(33).fill(9)]) {
      const whole = encodePush(keyExpr("0/" + "k".repeat(keyLen)), attachment ? { kind: "put", payload: cdr, attachment } : { kind: "put", payload: cdr });
      const chunk = 64_000;
      for (let at = 0; at < whole.byteLength; at += chunk) {
        const end = Math.min(whole.byteLength, at + chunk);
        router.deliver(encodeFragment({ reliable: true, more: end < whole.byteLength, sn: sn++, first: at === 0, payload: whole.subarray(at, end) }));
      }
    }
  }
  expect(got).toHaveLength(32);
  expect(session.stats.payloadsRealigned).toBe(0);
  for (const s of got) {
    expect(s.payload.byteOffset % 8).toBe(4);
    expect(s.payload.byteLength).toBe(cdr.byteLength);
    expect(s.payload).toEqual(cdr);
    const msg = codecs.decode<{ position: Float64Array }>("sensor_msgs/msg/JointState", s.payload);
    expect(msg.position.buffer).toBe(s.payload.buffer);
    expect(msg.position.length).toBe(20_000);
  }
  session.close();
});

test("a first fragment that stops before the payload still yields an aligned payload", async () => {
  const { session, router } = await open();
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  const cdr = jointState(3000);
  const whole = encodePush(keyExpr("0/some/long/key/expression"), { kind: "put", payload: cdr });
  expect(payloadLocation(whole.subarray(0, 4))).toBeUndefined();
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 1, first: true, payload: whole.subarray(0, 4) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 2, payload: whole.subarray(4) }));
  expect(got).toHaveLength(1);
  expect((got[0]?.payload.byteOffset ?? 0) % 8).toBe(4);
  expect(got[0]?.payload).toEqual(cdr);
  session.close();
});

test("payloadLocation finds the payload of a push and of a reply from the first fragment alone", () => {
  const cdr = jointState(20_000);
  const push = encodePush(keyExpr("0/a/b"), { kind: "put", payload: cdr, attachment: new Uint8Array(33) });
  const at = payloadLocation(push.subarray(0, 1000));
  expect(at?.length).toBe(cdr.byteLength);
  expect((at?.offset ?? 0) + (at?.length ?? 0)).toBe(push.byteLength);
  expect(push.subarray(at?.offset, (at?.offset ?? 0) + cdr.byteLength)).toEqual(cdr);
  const reply = encodeResponse({ requestId: 3, wireExpr: keyExpr("svc/x"), body: { kind: "put", payload: cdr } });
  const rat = payloadLocation(reply.subarray(0, 1000));
  expect((rat?.offset ?? 0) + (rat?.length ?? 0)).toBe(reply.byteLength);
  expect(reply.subarray(rat?.offset, (rat?.offset ?? 0) + cdr.byteLength)).toEqual(cdr);
  // Nothing to find in a message without a payload, in one that is complete, or in a cut-off header.
  expect(payloadLocation(encodeResponseFinal(5))).toBeUndefined();
  expect(payloadLocation(encodePush(keyExpr("a"), { kind: "put", payload: Uint8Array.from([1]) }))).toBeUndefined();
  expect(payloadLocation(push.subarray(0, 4))).toBeUndefined();
});

test("query payloads and reply payloads are aligned too", async () => {
  const { session, router } = await open();
  const queries: { payload?: Uint8Array }[] = [];
  session.declareQueryable("svc/**", (q) => {
    queries.push(q);
    q.finish();
  });
  for (let keyLen = 1; keyLen <= 9; keyLen++) {
    router.push(undefined, encodeRequest({ id: keyLen, wireExpr: keyExpr("svc/" + "k".repeat(keyLen)), body: { encoding: { id: 0 }, payload: Uint8Array.from([1, 2, 3, 4, 5]) } }));
  }
  expect(queries).toHaveLength(9);
  for (const q of queries) {
    expect((q.payload?.byteOffset ?? 0) % 8).toBe(4);
    expect(Array.from(q.payload ?? [])).toEqual([1, 2, 3, 4, 5]);
  }
  const replies: Uint8Array[] = [];
  for (let keyLen = 1; keyLen <= 9; keyLen++) {
    const pending = session.get("svc/q", { timeoutMs: 50 }).then((r) => replies.push(...r.map((x) => x.payload)));
    const req = router.networkSent().filter((m) => m.kind === "request").at(-1);
    const id = req?.kind === "request" ? req.id : -1;
    router.push(undefined, encodeResponse({ requestId: id, wireExpr: keyExpr("svc/" + "k".repeat(keyLen)), body: { kind: "put", payload: Uint8Array.from([9, 9, 9]) } }), encodeResponseFinal(id));
    await pending;
  }
  expect(replies).toHaveLength(9);
  for (const r of replies) expect(r.byteOffset % 8).toBe(4);
  session.close();
});

test("samples carry receive timing only when it is enabled", async () => {
  let t = 1000;
  const router = new FakeRouter();
  const p = Session.open("ws://router", { createSocket: () => router, reconnect: false, timing: true, now: () => (t += 10) });
  router.connect();
  const session = await p;
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  const whole = encodePush(keyExpr("0/k"), { kind: "put", payload: new Uint8Array(3000) });
  t = 5000;
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 1, first: true, payload: whole.subarray(0, 1000) }));
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 2, payload: whole.subarray(1000, 2000) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 3, payload: whole.subarray(2000) }));
  const timing = got[0]?.timing;
  expect(timing).toEqual({ firstFragmentAt: 5010, lastFragmentAt: 5030, reassembledAt: 5040 });
  router.push(undefined, encodePush(keyExpr("0/k"), { kind: "put", payload: Uint8Array.from([1]) }));
  expect(got[1]?.timing?.firstFragmentAt).toBe(got[1]?.timing?.lastFragmentAt);
  expect((got[1]?.timing?.reassembledAt ?? 0) > (got[1]?.timing?.lastFragmentAt ?? 0)).toBe(true);
  session.close();

  const plain = await open();
  const seen: Sample[] = [];
  plain.session.declareSubscriber("0/**", (s) => seen.push(s));
  plain.router.push(undefined, encodePush(keyExpr("0/k"), { kind: "put", payload: Uint8Array.from([1]) }));
  expect(seen[0]?.timing).toBeUndefined();
  plain.session.close();
});

test("a message longer or shorter than its first fragment announced is handled without corrupting the next", async () => {
  const { session, router } = await open();
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  const cdr = jointState(3000);
  const whole = encodePush(keyExpr("0/key"), { kind: "put", payload: cdr });
  // Truncated: the last fragment ends early.
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 1, first: true, payload: whole.subarray(0, 1000) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 2, payload: whole.subarray(1000, 2000) }));
  expect(got).toHaveLength(0);
  expect(session.stats.decodeErrors).toBe(1);
  // Overlong: bytes follow the announced payload; the message does not decode, and the session stays usable.
  const extra = new Uint8Array(whole.byteLength + 10);
  extra.set(whole);
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 3, first: true, payload: extra.subarray(0, 1000) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 4, payload: extra.subarray(1000) }));
  expect(got).toHaveLength(0);
  expect(session.stats.decodeErrors).toBe(2);
  router.deliver(encodeFragment({ reliable: true, more: true, sn: 5, first: true, payload: whole.subarray(0, 1000) }));
  router.deliver(encodeFragment({ reliable: true, more: false, sn: 6, payload: whole.subarray(1000) }));
  expect(got).toHaveLength(1);
  expect(got[0]?.payload).toEqual(cdr);
  session.close();
});

test("deferred reassembly delivers the same aligned samples", async () => {
  const router = new FakeRouter();
  const p = Session.open("ws://router", { createSocket: () => router, reconnect: false, reassembly: "deferred" });
  router.connect();
  const session = await p;
  const got: Sample[] = [];
  session.declareSubscriber("0/**", (s) => got.push(s));
  const cdr = jointState(20_000);
  for (let keyLen = 1; keyLen <= 8; keyLen++) {
    const whole = encodePush(keyExpr("0/" + "k".repeat(keyLen)), { kind: "put", payload: cdr });
    router.deliver(encodeFragment({ reliable: true, more: true, sn: keyLen * 10, first: true, payload: whole.subarray(0, 64_000) }));
    router.deliver(encodeFragment({ reliable: true, more: true, sn: keyLen * 10 + 1, payload: whole.subarray(64_000, 128_000) }));
    router.deliver(encodeFragment({ reliable: true, more: false, sn: keyLen * 10 + 2, payload: whole.subarray(128_000) }));
  }
  expect(got).toHaveLength(8);
  for (const s of got) {
    expect(s.payload.byteOffset % 8).toBe(4);
    expect(s.payload).toEqual(cdr);
  }
  expect(session.stats.payloadsRealigned).toBe(0);
  session.close();
});
