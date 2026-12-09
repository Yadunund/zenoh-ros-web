// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The TypeScript Zenoh client's codec against byte sequences produced by the Zenoh 1.10.1
// reference codec (scripts/zenoh-wire-vectors). Messages the client sends must encode to the
// same bytes; messages it receives must decode to the same values.

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { DecodeError, Reader, Writer } from "../../src/zenoh/buffer.js";
import {
  decodeBatch,
  decodeNetworkMessage,
  encodeClose,
  encodeDeclare,
  encodeFrame,
  encodeInitAck,
  encodeInitSyn,
  encodeInterest,
  encodeKeepAlive,
  encodeOpenAck,
  encodeOpenSyn,
  encodePush,
  encodeRequest,
  encodeResponse,
  encodeResponseFinal,
  encodeFragment,
  InterestMode,
  InterestOption,
  keyExpr,
  type Frame,
  type NetworkMessage,
  type TransportMessage,
} from "../../src/zenoh/messages.js";

interface Vectors {
  vle: { value: string; hex: string }[];
  fragmented_push_fragments: string[];
  fragmented_push_message: string;
  [name: string]: unknown;
}

const vectors = JSON.parse(readFileSync(new URL("./fixtures/zenoh-wire-vectors.json", import.meta.url), "utf8")) as Vectors;

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
}

function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function vec(name: string): string {
  const v = vectors[name];
  if (typeof v !== "string") throw new Error(`no vector ${name}`);
  return v;
}

const ZID = Uint8Array.from({ length: 16 }, (_, i) => i + 1);
const COOKIE = Uint8Array.from([0xaa, 0xbb, 0xcc]);
const ATTACHMENT = Uint8Array.from({ length: 33 }, (_, i) => i);
const PAYLOAD = Uint8Array.from([0, 1, 0, 0, 10, 20, 30, 40, 50]);

function frame(sn: number, messages: Uint8Array[]): string {
  return hex(encodeFrame(true, sn, messages));
}

function onlyFrame(name: string): Frame {
  const msgs = decodeBatch(bytes(vec(name)));
  expect(msgs).toHaveLength(1);
  const m = msgs[0] as TransportMessage;
  expect(m.kind).toBe("frame");
  return m as Frame;
}

test("variable-length integers match the reference encoding", () => {
  for (const { value, hex: h } of vectors.vle) {
    const v = BigInt(value);
    expect(hex(new Writer().vleBig(v).finish())).toBe(h);
    expect(new Reader(bytes(h)).vleBig()).toBe(v);
    if (v <= BigInt(Number.MAX_SAFE_INTEGER)) {
      expect(hex(new Writer().vle(Number(v)).finish())).toBe(h);
      expect(new Reader(bytes(h)).vle()).toBe(Number(v));
    }
  }
});

test("a variable-length integer past 2^53 is refused by vle() and a truncated one by the reader", () => {
  const big = bytes(vectors.vle[vectors.vle.length - 1]?.hex ?? "");
  expect(() => new Reader(big).vle()).toThrow(DecodeError);
  expect(() => new Reader(Uint8Array.from([0x80])).vle()).toThrow(DecodeError);
  expect(() => new Writer().vle(-1)).toThrow(RangeError);
  expect(() => new Writer().vle(2 ** 53)).toThrow(RangeError);
});

test("handshake messages the client sends are byte-identical to the reference codec", () => {
  expect(hex(encodeInitSyn({ zid: ZID, patch: true }))).toBe(vec("init_syn_patch"));
  expect(hex(encodeInitSyn({ zid: ZID, patch: true, qos: true }))).toBe(vec("init_syn_qos_patch"));
  expect(hex(encodeOpenSyn({ leaseMs: 10_000, initialSn: 0x0abc_def1, cookie: COOKIE }))).toBe(vec("open_syn_seconds"));
  expect(hex(encodeOpenSyn({ leaseMs: 1500, initialSn: 0x0abc_def1, cookie: COOKIE }))).toBe(vec("open_syn_millis"));
  expect(hex(encodeKeepAlive())).toBe(vec("keep_alive"));
  expect(hex(encodeClose(2, true))).toBe(vec("close_session"));
});

test("handshake replies decode and re-encode identically", () => {
  const sized = decodeBatch(bytes(vec("init_ack_sized")))[0];
  expect(sized).toMatchObject({ kind: "init-ack", version: 9, whatami: 0, batchSize: 8192, qos: true, patch: 1 });
  expect(sized && "zid" in sized ? sized.zid : null).toEqual(ZID);
  expect(sized && "cookie" in sized ? sized.cookie : null).toEqual(COOKIE);
  expect(hex(encodeInitAck({ zid: ZID, cookie: COOKIE, batchSize: 8192, qos: true, patch: 1 }))).toBe(vec("init_ack_sized"));

  const plain = decodeBatch(bytes(vec("init_ack_default")))[0];
  expect(plain).toMatchObject({ kind: "init-ack", batchSize: 65535, qos: false, patch: 0 });
  expect(hex(encodeInitAck({ zid: ZID, cookie: COOKIE }))).toBe(vec("init_ack_default"));

  expect(decodeBatch(bytes(vec("open_ack_seconds")))[0]).toEqual({ kind: "open-ack", leaseMs: 60_000, initialSn: 1234 });
  expect(hex(encodeOpenAck({ leaseMs: 60_000, initialSn: 1234 }))).toBe(vec("open_ack_seconds"));
  expect(decodeBatch(bytes(vec("keep_alive")))).toEqual([{ kind: "keep-alive" }]);
  expect(decodeBatch(bytes(vec("close_session")))).toEqual([{ kind: "close", reason: 2, session: true }]);
});

test("declarations encode like the reference codec and decode back", () => {
  const sub = encodeDeclare({ kind: "subscriber", id: 3, wireExpr: keyExpr("0/bench/**") });
  expect(frame(5, [sub])).toBe(vec("frame_declare_subscriber"));
  expect(onlyFrame("frame_declare_subscriber").messages).toEqual([
    { kind: "declare", body: { kind: "subscriber", id: 3, wireExpr: keyExpr("0/bench/**") } },
  ]);

  const key = "@ros2_lv/0/abc/0/1/NN/%/%/node";
  expect(frame(6, [encodeDeclare({ kind: "token", id: 4, wireExpr: keyExpr(key) })])).toBe(vec("frame_declare_token"));
  expect(frame(7, [encodeDeclare({ kind: "undeclare-token", id: 4, wireExpr: keyExpr(key) })])).toBe(vec("frame_undeclare_token"));
  expect(onlyFrame("frame_undeclare_token").messages).toEqual([
    { kind: "declare", body: { kind: "undeclare-token", id: 4, wireExpr: keyExpr(key) } },
  ]);

  const answer = [
    encodeDeclare({ kind: "token", id: 9, wireExpr: keyExpr("@ros2_lv/0/peer/0/1/NN/%/%/other") }, 7),
    encodeDeclare({ kind: "final" }, 7),
  ];
  expect(frame(8, answer)).toBe(vec("frame_declare_token_answer"));
  expect(onlyFrame("frame_declare_token_answer").messages).toEqual([
    { kind: "declare", interestId: 7, body: { kind: "token", id: 9, wireExpr: keyExpr("@ros2_lv/0/peer/0/1/NN/%/%/other") } },
    { kind: "declare", interestId: 7, body: { kind: "final" } },
  ]);

  expect(frame(9, [encodeDeclare({ kind: "keyexpr", id: 12, wireExpr: keyExpr("0/bench/image") })])).toBe(vec("frame_declare_keyexpr"));
  expect(onlyFrame("frame_declare_keyexpr").messages).toEqual([
    { kind: "declare", body: { kind: "keyexpr", id: 12, wireExpr: keyExpr("0/bench/image") } },
  ]);
});

test("interests encode like the reference codec and decode back", () => {
  const cur = encodeInterest({ id: 7, mode: InterestMode.Current, options: InterestOption.Tokens, wireExpr: keyExpr("@ros2_lv/**") });
  expect(frame(10, [cur])).toBe(vec("frame_interest_current_tokens"));
  expect(onlyFrame("frame_interest_current_tokens").messages).toEqual([
    { kind: "interest", id: 7, mode: InterestMode.Current, options: InterestOption.Tokens, wireExpr: keyExpr("@ros2_lv/**") },
  ]);
  const both = encodeInterest({ id: 8, mode: InterestMode.CurrentFuture, options: InterestOption.Tokens, wireExpr: keyExpr("@ros2_lv/0/**") });
  expect(frame(11, [both])).toBe(vec("frame_interest_current_future_tokens"));
  const fin = encodeInterest({ id: 8, mode: InterestMode.Final, options: 0 });
  expect(frame(12, [fin])).toBe(vec("frame_interest_final"));
  expect(onlyFrame("frame_interest_final").messages).toEqual([{ kind: "interest", id: 8, mode: InterestMode.Final, options: 0 }]);
});

const TIMESTAMP = { time: 0x0123_4567_89ab_cdefn, zid: Uint8Array.from([9, 8, 7, 6]) };

test("push messages encode like the reference codec and decode back", () => {
  expect(frame(13, [encodePush(keyExpr("0/bench/joint_states"), { kind: "put", payload: PAYLOAD })])).toBe(vec("frame_push_put_plain"));
  expect(onlyFrame("frame_push_put_plain").messages).toEqual([
    { kind: "push", wireExpr: keyExpr("0/bench/joint_states"), body: { kind: "put", payload: PAYLOAD } },
  ]);

  const full = encodePush(keyExpr("0/bench/joint_states"), {
    kind: "put",
    timestamp: TIMESTAMP,
    encoding: { id: 5, schema: new TextEncoder().encode("cdr") },
    attachment: ATTACHMENT,
    payload: PAYLOAD,
  });
  expect(frame(14, [full])).toBe(vec("frame_push_put_full"));
  expect(onlyFrame("frame_push_put_full").messages).toEqual([
    {
      kind: "push",
      wireExpr: keyExpr("0/bench/joint_states"),
      body: { kind: "put", timestamp: TIMESTAMP, encoding: { id: 5, schema: new TextEncoder().encode("cdr") }, attachment: ATTACHMENT, payload: PAYLOAD },
    },
  ]);

  const del = encodePush(keyExpr("0/bench/gone"), { kind: "del", timestamp: TIMESTAMP, attachment: ATTACHMENT });
  expect(frame(15, [del])).toBe(vec("frame_push_del"));
  expect(onlyFrame("frame_push_del").messages).toEqual([
    { kind: "push", wireExpr: keyExpr("0/bench/gone"), body: { kind: "del", timestamp: TIMESTAMP, attachment: ATTACHMENT } },
  ]);

  const scoped = { scope: 12, suffix: "/_buf_cpu", senderMapping: true };
  expect(frame(16, [encodePush(scoped, { kind: "put", payload: PAYLOAD })])).toBe(vec("frame_push_scoped"));
  expect(onlyFrame("frame_push_scoped").messages).toEqual([{ kind: "push", wireExpr: scoped, body: { kind: "put", payload: PAYLOAD } }]);
});

test("a frame carries several network messages", () => {
  const two = [
    encodeDeclare({ kind: "subscriber", id: 1, wireExpr: keyExpr("a/b") }),
    encodePush(keyExpr("a/b"), { kind: "put", payload: Uint8Array.from([1, 2, 3]) }),
  ];
  expect(frame(17, two)).toBe(vec("frame_two_messages"));
  const f = onlyFrame("frame_two_messages");
  expect(f.sn).toBe(17);
  expect(f.reliable).toBe(true);
  expect(f.messages.map((m) => m.kind)).toEqual(["declare", "push"]);
});

test("queries encode like the reference codec and replies decode", () => {
  const req = encodeRequest({
    id: 1,
    wireExpr: keyExpr("svc/add_two_ints"),
    parameters: "a=b",
    body: { encoding: { id: 3 }, payload: Uint8Array.from([7, 7, 7]) },
    attachment: ATTACHMENT,
    timeoutMs: 5000,
  });
  expect(frame(18, [req])).toBe(vec("frame_request_query"));
  expect(onlyFrame("frame_request_query").messages).toEqual([
    {
      kind: "request",
      id: 1,
      wireExpr: keyExpr("svc/add_two_ints"),
      target: 0,
      timeoutMs: 5000,
      query: {
        kind: "query",
        parameters: "a=b",
        consolidation: 0,
        body: { encoding: { id: 3 }, payload: Uint8Array.from([7, 7, 7]) },
        attachment: ATTACHMENT,
      },
    },
  ]);

  const reply = encodeResponse({ requestId: 1, wireExpr: keyExpr("svc/add_two_ints"), body: { kind: "put", payload: Uint8Array.from([4, 5, 6]) } });
  expect(frame(19, [reply, encodeResponseFinal(1)])).toBe(vec("frame_response_reply_put"));
  expect(onlyFrame("frame_response_reply_put").messages).toEqual([
    {
      kind: "response",
      requestId: 1,
      wireExpr: keyExpr("svc/add_two_ints"),
      body: { kind: "reply", consolidation: 0, body: { kind: "put", payload: Uint8Array.from([4, 5, 6]) } },
    },
    { kind: "response-final", requestId: 1 },
  ]);

  const err = encodeResponse({
    requestId: 1,
    wireExpr: keyExpr("svc/add_two_ints"),
    body: { kind: "err", encoding: { id: 2 }, payload: new TextEncoder().encode("nope") },
  });
  expect(frame(20, [err])).toBe(vec("frame_response_err"));
  expect(onlyFrame("frame_response_err").messages).toEqual([
    {
      kind: "response",
      requestId: 1,
      wireExpr: keyExpr("svc/add_two_ints"),
      body: { kind: "err", encoding: { id: 2 }, payload: new TextEncoder().encode("nope") },
    },
  ]);
});

test("fragments encode like the reference codec and decode with their markers", () => {
  expect(hex(encodeFragment({ reliable: true, more: true, sn: 21, first: true, payload: Uint8Array.from([1, 2, 3, 4]) }))).toBe(vec("fragment_first_more"));
  expect(hex(encodeFragment({ reliable: true, more: false, sn: 22, payload: Uint8Array.from([5, 6]) }))).toBe(vec("fragment_last"));
  expect(decodeBatch(bytes(vec("fragment_first_more")))).toEqual([
    { kind: "fragment", reliable: true, more: true, sn: 21, priority: 5, first: true, drop: false, payload: Uint8Array.from([1, 2, 3, 4]) },
  ]);
  expect(decodeBatch(bytes(vec("fragment_last")))).toEqual([
    { kind: "fragment", reliable: true, more: false, sn: 22, priority: 5, first: false, drop: false, payload: Uint8Array.from([5, 6]) },
  ]);
});

test("a fragment on a priority channel carries its priority", () => {
  const f = encodeFragment({ reliable: true, more: true, sn: 7, first: true, priority: 2, payload: Uint8Array.from([9]) });
  expect(decodeBatch(f)).toEqual([{ kind: "fragment", reliable: true, more: true, sn: 7, priority: 2, first: true, drop: false, payload: Uint8Array.from([9]) }]);
  expect(encodeFragment({ reliable: true, more: false, sn: 7, priority: 5, payload: Uint8Array.from([9]) })).toEqual(
    encodeFragment({ reliable: true, more: false, sn: 7, payload: Uint8Array.from([9]) }),
  );
});

test("the payloads of consecutive fragments concatenate to one decodable network message", () => {
  const parts = vectors.fragmented_push_fragments.map((h) => decodeBatch(bytes(h))[0]);
  expect(parts.map((p) => (p?.kind === "fragment" ? [p.sn, p.more, p.first] : null))).toEqual([
    [30, true, true],
    [31, true, false],
    [32, false, false],
  ]);
  const whole = new Uint8Array(parts.reduce((n, p) => n + (p?.kind === "fragment" ? p.payload.byteLength : 0), 0));
  let at = 0;
  for (const p of parts) {
    if (p?.kind !== "fragment") throw new Error("not a fragment");
    whole.set(p.payload, at);
    at += p.payload.byteLength;
  }
  expect(hex(whole)).toBe(vectors.fragmented_push_message);
  const msg = decodeNetworkMessage(whole) as NetworkMessage;
  expect(msg.kind).toBe("push");
  if (msg.kind !== "push" || msg.body.kind !== "put") throw new Error("expected a put");
  expect(msg.wireExpr.suffix).toBe("0/bench/image/x/_buf_cpu");
  expect(msg.body.payload).toEqual(Uint8Array.from({ length: 1000 }, (_, i) => i % 251));
});

test("truncated and malformed input raises DecodeError", () => {
  const good = bytes(vec("frame_push_put_full"));
  for (const cut of [1, 3, 10, good.length - 1]) expect(() => decodeBatch(good.subarray(0, cut))).toThrow(DecodeError);
  expect(() => decodeBatch(Uint8Array.from([0x1f]))).toThrow();
});

test("unknown extensions are skipped by their encoding", () => {
  // A keep-alive with the Z flag and one unit extension, one z64 extension, one zbuf extension.
  const batch = Uint8Array.from([0x04 | 0x80, 0x80 | 0x0a, 0x80 | 0x20 | 0x0b, 0x81, 0x01, 0x40 | 0x0c, 0x02, 0xaa, 0xbb]);
  expect(decodeBatch(batch)).toEqual([{ kind: "keep-alive" }]);
});

test("trailing unknown transport message ids are rejected", () => {
  expect(() => decodeBatch(Uint8Array.from([0x0a]))).toThrow(DecodeError);
});
