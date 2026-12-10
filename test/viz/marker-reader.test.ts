// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The marker reader against the codec: every marker of the captured payloads reads to the same values,
// strings and nested objects are reused across markers, and a display fed payloads draws what the
// same display fed decoded messages draws.

import { describe, expect, test } from "vitest";
import { copyMarker, emptyMarker, MarkerReader } from "../../src/viz/builtin/marker/marker-reader.js";
import type { Marker } from "../../src/viz/builtin/marker/visuals.js";
import { DisplayHost, MarkerDisplay } from "../../src/viz/index.js";
import { decode, encode } from "./fixture-decode.js";

type MarkerArray = { markers: Marker[] };

/** Plain values of a marker: typed arrays as number arrays. */
function plain(m: Marker): unknown {
  return JSON.parse(JSON.stringify(m, (_, v: unknown) => (ArrayBuffer.isView(v) ? Array.from(v as Uint8Array) : v)));
}

/** The payload in an 8-byte aligned body, as the transport delivers it. */
function payloadOf(type: string, message: unknown): Uint8Array {
  const bytes = encode(type, message);
  const backing = new ArrayBuffer(bytes.length + 8);
  const out = new Uint8Array(backing, 4, bytes.length);
  out.set(bytes);
  return out;
}

describe("MarkerReader", () => {
  for (const name of ["marker_array", "marker_array_shapes", "marker_array_removals"]) {
    test(`reads every marker of ${name} as the codec does`, () => {
      const { message } = decode<MarkerArray>(name);
      const read: unknown[] = [];
      new MarkerReader().readArray(payloadOf("visualization_msgs/msg/MarkerArray", message), (m) => read.push(plain(m)));
      expect(read).toEqual(message.markers.map(plain));
    });
  }

  test("reads a single Marker payload", () => {
    const { message } = decode<Marker>("marker");
    let read: unknown = null;
    new MarkerReader().readOne(payloadOf("visualization_msgs/msg/Marker", message), (m) => (read = plain(m)));
    expect(read).toEqual(plain(message));
  });

  test("reuses one marker object, its points and a repeated string", () => {
    const { message } = decode<MarkerArray>("marker_array_shapes");
    const seen = new Set<Marker>();
    const points = new Set<unknown>();
    const namespaces: string[] = [];
    new MarkerReader().readArray(payloadOf("visualization_msgs/msg/MarkerArray", message), (m) => {
      seen.add(m);
      if (m.points[0]) points.add(m.points[0]);
      namespaces.push(m.ns);
    });
    expect(seen.size).toBe(1);
    expect(points.size).toBe(1);
    expect(namespaces.length).toBe(message.markers.length);
  });

  test("rejects a truncated payload and a big-endian one", () => {
    const { message } = decode<MarkerArray>("marker_array_shapes");
    const bytes = payloadOf("visualization_msgs/msg/MarkerArray", message);
    expect(() => new MarkerReader().readArray(bytes.subarray(0, bytes.length - 40), () => undefined)).toThrow();
    const big = Uint8Array.from(bytes);
    big[1] = 0;
    expect(() => new MarkerReader().readArray(big, () => undefined)).toThrow(/little-endian/);
  });

  test("copyMarker copies into the target's own objects and owns its bytes", () => {
    const { message } = decode<MarkerArray>("marker_array_shapes");
    const to = emptyMarker();
    for (const m of message.markers) {
      const before = to.pose;
      copyMarker(m, to);
      expect(to.pose).toBe(before);
      expect(plain(to)).toEqual(plain(m));
      if (m.mesh_file.data.length > 0) expect(to.mesh_file.data).not.toBe(m.mesh_file.data);
    }
  });
});

test("a display fed payloads holds and draws what it holds when fed decoded messages", () => {
  const { message } = decode<MarkerArray>("marker_array_shapes");
  const host = (): { h: DisplayHost; d: MarkerDisplay } => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new MarkerDisplay("marker-array", {});
    h.add(d);
    h.tf.setTransform("map", "base_link", 0, { x: 5, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 });
    return { h, d };
  };
  const a = host();
  a.d.feedArray(message as never);
  a.h.update(0);
  const b = host();
  b.d.feedPayload(payloadOf("visualization_msgs/msg/MarkerArray", message), true);
  b.h.update(0);
  expect(b.d.size()).toBe(a.d.size());
  expect(b.d.inventory).toEqual(a.d.inventory);
  a.h.dispose();
  b.h.dispose();
});
