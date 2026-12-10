// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import { PerformanceObserver } from "node:perf_hooks";
import { describe, expect, test } from "vitest";
import { createCodecs, standardRegistry } from "../../src/cdr/index.js";
import {
  createTransform,
  LATEST,
  TfBuffer,
  TfError,
  TfExtrapolationError,
  TfFrameNotFoundError,
  TfNotConnectedError,
  type QuaternionLike,
  type TfMessageLike,
  type Vector3Like,
} from "../../src/viz/tf/index.js";

const ID: QuaternionLike = { x: 0, y: 0, z: 0, w: 1 };
const at = (x: number, y = 0, z = 0): Vector3Like => ({ x, y, z });
const aboutZ = (rad: number): QuaternionLike => ({ x: 0, y: 0, z: Math.sin(rad / 2), w: Math.cos(rad / 2) });

function expectVec(v: Vector3Like, x: number, y: number, z: number): void {
  expect(v.x).toBeCloseTo(x, 9);
  expect(v.y).toBeCloseTo(y, 9);
  expect(v.z).toBeCloseTo(z, 9);
}

function yawOf(q: QuaternionLike): number {
  return 2 * Math.atan2(q.z, q.w);
}

describe("chains and branches", () => {
  test("a chain composes translations; the inverse lookup negates them", () => {
    const tf = new TfBuffer();
    tf.setTransform("world", "a", 1, at(1), ID);
    tf.setTransform("a", "b", 1, at(0, 2), ID);
    expectVec(tf.lookup("world", "b", 1).translation, 1, 2, 0);
    expectVec(tf.lookup("b", "world", 1).translation, -1, -2, 0);
  });

  test("rotations apply to the translations below them", () => {
    const tf = new TfBuffer();
    tf.setTransform("world", "a", 1, at(0), aboutZ(Math.PI / 2));
    tf.setTransform("a", "b", 1, at(1), ID);
    const t = tf.lookup("world", "b", 1);
    expectVec(t.translation, 0, 1, 0);
    expect(yawOf(t.rotation)).toBeCloseTo(Math.PI / 2, 9);
    const back = tf.lookup("b", "world", 1);
    expectVec(back.translation, -1, 0, 0);
    expect(yawOf(back.rotation)).toBeCloseTo(-Math.PI / 2, 9);
  });

  test("a lookup between branches goes through the common ancestor", () => {
    const tf = new TfBuffer();
    tf.setTransform("base", "left", 1, at(0, 1), ID);
    tf.setTransform("base", "right", 1, at(0, -1), ID);
    tf.setTransform("right", "hand", 1, at(1), ID);
    expectVec(tf.lookup("left", "right", 1).translation, 0, -2, 0);
    expectVec(tf.lookup("left", "hand", 1).translation, 1, -2, 0);
  });

  test("a lookup of a frame in itself is the identity, and the target may be an ancestor or a descendant", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 1, at(3), ID);
    expectVec(tf.lookup("b", "b", 1).translation, 0, 0, 0);
    expectVec(tf.lookup("a", "b", 1).translation, 3, 0, 0);
    expectVec(tf.lookup("b", "a", 1).translation, -3, 0, 0);
  });

  test("leading slashes of frame names are ignored", () => {
    const tf = new TfBuffer();
    tf.setTransform("/world", "/a", 1, at(1), ID);
    expectVec(tf.lookup("world", "/a", 1).translation, 1, 0, 0);
    expect(tf.frames()).toEqual(["world", "a"]);
  });

  test("a non-unit quaternion is normalised and a zero one refused", () => {
    const tf = new TfBuffer();
    expect(tf.setTransform("a", "b", 1, at(0), { x: 0, y: 0, z: 0, w: 2 })).toBe(true);
    expect(tf.lookup("a", "b", 1).rotation.w).toBeCloseTo(1, 12);
    expect(tf.setTransform("a", "c", 1, at(0), { x: 0, y: 0, z: 0, w: 0 })).toBe(false);
    expect(tf.setTransform("a", "a", 1, at(0), ID)).toBe(false);
    expect(tf.setTransform("a", "d", Number.NaN, at(0), ID)).toBe(false);
  });
});

describe("static and dynamic edges", () => {
  test("a static edge holds at every time and a path of static edges has time 0", () => {
    const tf = new TfBuffer();
    tf.setTransform("map", "odom", 0, at(5), ID, true);
    expectVec(tf.lookup("map", "odom", 123.4).translation, 5, 0, 0);
    expectVec(tf.lookup("map", "odom", 1e-3).translation, 5, 0, 0);
    expect(tf.lookup("map", "odom").stamp).toBe(0);
    expect(tf.isStatic("odom")).toBe(true);
  });

  test("static plus dynamic: the time bound comes from the dynamic edge only", () => {
    const tf = new TfBuffer();
    tf.setTransform("map", "odom", 0, at(5), ID, true);
    tf.setTransform("odom", "base", 10, at(1), ID);
    tf.setTransform("odom", "base", 11, at(2), ID);
    expectVec(tf.lookup("map", "base", 10.5).translation, 6.5, 0, 0);
    expect(tf.lookup("map", "base").stamp).toBe(11);
    expectVec(tf.lookup("map", "base").translation, 7, 0, 0);
    expect(() => tf.lookup("map", "base", 12)).toThrow(TfExtrapolationError);
  });

  test("a dynamic transform turns a static edge dynamic and the reverse", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 0, at(1), ID, true);
    expect(tf.isStatic("b")).toBe(true);
    tf.setTransform("a", "b", 4, at(2), ID);
    expect(tf.isStatic("b")).toBe(false);
    expect(() => tf.lookup("a", "b", 1)).toThrow(TfExtrapolationError);
    tf.setTransform("a", "b", 0, at(9), ID, true);
    expectVec(tf.lookup("a", "b", 1).translation, 9, 0, 0);
    expect(tf.history("b")).toBeNull();
  });
});

describe("interpolation", () => {
  test("translations interpolate linearly and rotations by slerp", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 10, at(0), ID);
    tf.setTransform("a", "b", 12, at(4, 2), aboutZ(Math.PI / 2));
    const half = tf.lookup("a", "b", 11);
    expectVec(half.translation, 2, 1, 0);
    expect(yawOf(half.rotation)).toBeCloseTo(Math.PI / 4, 9);
    const quarter = tf.lookup("a", "b", 10.5);
    expectVec(quarter.translation, 1, 0.5, 0);
    expect(yawOf(quarter.rotation)).toBeCloseTo(Math.PI / 8, 9);
    expect(quarter.stamp).toBe(10.5);
  });

  test("slerp takes the shortest arc", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 0, at(0), aboutZ(Math.PI * 0.9));
    tf.setTransform("a", "b", 1, at(0), aboutZ(-Math.PI * 0.9));
    // Both are 0.2 pi apart through pi, so the midpoint is a half turn, not the identity.
    const mid = tf.lookup("a", "b", 0.5);
    expect(Math.abs(Math.abs(yawOf(mid.rotation)) - Math.PI)).toBeLessThan(1e-9);
  });

  test("interpolation applies along a chain, each edge at the same time", () => {
    const tf = new TfBuffer();
    tf.setTransform("w", "a", 0, at(0), ID);
    tf.setTransform("w", "a", 2, at(2), ID);
    tf.setTransform("a", "b", 0, at(0, 0), ID);
    tf.setTransform("a", "b", 4, at(0, 4), ID);
    expectVec(tf.lookup("w", "b", 1).translation, 1, 1, 0);
  });

  test("a time equal to a sample's stamp returns that sample", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 1, at(1), ID);
    tf.setTransform("a", "b", 2, at(2), ID);
    expectVec(tf.lookup("a", "b", 2).translation, 2, 0, 0);
    expectVec(tf.lookup("a", "b", 1).translation, 1, 0, 0);
  });
});

describe("latest common time", () => {
  test("is the smallest newest stamp over the dynamic edges of the path", () => {
    const tf = new TfBuffer();
    tf.setTransform("w", "a", 5, at(0), ID);
    tf.setTransform("w", "a", 6, at(1), ID);
    tf.setTransform("a", "b", 7, at(0), ID);
    tf.setTransform("a", "b", 8, at(1), ID);
    tf.setTransform("w", "c", 100, at(0), ID);
    expect(tf.latestCommonTime("w", "b")).toBe(6);
    expect(tf.latestCommonTime("b", "w")).toBe(6);
    expect(tf.latestCommonTime("w", "a")).toBe(6);
    expect(tf.latestCommonTime("b", "c")).toBe(6);
    expect(tf.latestCommonTime("w", "c")).toBe(100);
    // The time is the latest common one even when an edge has no data that early.
    expect(() => tf.lookup("w", "b", LATEST)).toThrow(TfExtrapolationError);
    expect(tf.lookup("w", "a", LATEST).stamp).toBe(6);
  });

  test("a path whose edges do not overlap in time fails with an extrapolation error at the latest common time", () => {
    const tf = new TfBuffer();
    tf.setTransform("w", "a", 1, at(0), ID);
    tf.setTransform("a", "b", 50, at(0), ID);
    expect(() => tf.lookup("w", "b")).toThrow(TfExtrapolationError);
  });

  test("an edge beyond the common ancestor is not consulted", () => {
    const tf = new TfBuffer();
    tf.setTransform("map", "odom", 1, at(1), ID);
    tf.setTransform("odom", "base", 100, at(1), ID);
    tf.setTransform("odom", "base", 101, at(2), ID);
    tf.setTransform("odom", "laser", 100, at(0, 1), ID);
    expectVec(tf.lookup("odom", "laser", 100).translation, 0, 1, 0);
    expectVec(tf.lookup("base", "laser", 100).translation, -1, 1, 0);
  });
});

describe("errors", () => {
  test("an unknown frame names the missing one", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 1, at(0), ID);
    const e = catchError(() => tf.lookup("a", "nope", 1));
    expect(e).toBeInstanceOf(TfFrameNotFoundError);
    expect((e as TfFrameNotFoundError).frame).toBe("nope");
    expect(catchError(() => tf.lookup("nope", "a", 1))).toBeInstanceOf(TfFrameNotFoundError);
    expect(tf.canTransform("a", "nope")).toBe(false);
  });

  test("frames in different trees are not connected", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 1, at(0), ID);
    tf.setTransform("c", "d", 1, at(0), ID);
    expect(() => tf.lookup("a", "d", 1)).toThrow(TfNotConnectedError);
    expect(() => tf.lookup("a", "d")).toThrow(TfNotConnectedError);
    expect(tf.canTransform("a", "d")).toBe(false);
  });

  test("a loop of parents is reported as not connected", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 1, at(0), ID);
    tf.setTransform("b", "a", 1, at(0), ID);
    tf.setTransform("x", "y", 1, at(0), ID);
    expect(() => tf.lookup("a", "y", 1)).toThrow(TfNotConnectedError);
  });

  test("extrapolation into the past and the future is refused and says which edge and range", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 10, at(0), ID);
    tf.setTransform("a", "b", 12, at(1), ID);
    const past = catchError(() => tf.lookup("a", "b", 9.9)) as TfExtrapolationError;
    expect(past).toBeInstanceOf(TfExtrapolationError);
    expect(past).toBeInstanceOf(TfError);
    expect([past.frame, past.requested, past.oldest, past.newest]).toEqual(["b", 9.9, 10, 12]);
    expect(past.message).toContain("past");
    const future = catchError(() => tf.lookup("a", "b", 12.1)) as TfExtrapolationError;
    expect(future.message).toContain("future");
    expect(tf.canTransform("a", "b", 11)).toBe(true);
    expect(tf.canTransform("a", "b", 13)).toBe(false);
  });

  test("a single sample answers only its own time", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 10, at(1), ID);
    expectVec(tf.lookup("a", "b", 10).translation, 1, 0, 0);
    expect(() => tf.lookup("a", "b", 10.001)).toThrow(TfExtrapolationError);
    expectVec(tf.lookup("a", "b").translation, 1, 0, 0);
  });

  test("tryLookup reports failure without throwing", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 10, at(1), ID);
    const out = createTransform();
    expect(tf.tryLookup("a", "b", 10, out)).toBe(true);
    expect(out.translation.x).toBe(1);
    expect(tf.tryLookup("a", "b", 99, out)).toBe(false);
    expect(tf.tryLookup("a", "zz", 10, out)).toBe(false);
    expect(tf.tryLookup("a", "b", -1, out)).toBe(false);
  });
});

describe("history", () => {
  test("samples older than the cache duration are pruned and a lookup there is an extrapolation error", () => {
    const tf = new TfBuffer({ cacheDurationS: 1 });
    for (let i = 0; i <= 50; i++) tf.setTransform("a", "b", i / 10, at(i), ID);
    const h = tf.history("b");
    expect(h?.newest).toBeCloseTo(5, 12);
    expect(h?.oldest).toBeGreaterThanOrEqual(4 - 1e-9);
    expect(h?.samples).toBeLessThanOrEqual(12);
    expect(() => tf.lookup("a", "b", 2)).toThrow(TfExtrapolationError);
    expectVec(tf.lookup("a", "b", 4.5).translation, 45, 0, 0);
  });

  test("a sample older than the cache reaches back is dropped and counted", () => {
    const tf = new TfBuffer({ cacheDurationS: 1 });
    tf.setTransform("a", "b", 10, at(1), ID);
    expect(tf.setTransform("a", "b", 8.5, at(2), ID)).toBe(false);
    expect(tf.droppedOld).toBe(1);
    expect(tf.history("b")?.samples).toBe(1);
    expect(tf.setTransform("a", "b", 9.5, at(3), ID)).toBe(true);
  });

  test("out-of-order stamps are placed by time, and an equal stamp replaces", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 3, at(3), ID);
    tf.setTransform("a", "b", 1, at(1), ID);
    tf.setTransform("a", "b", 2, at(2), ID);
    expectVec(tf.lookup("a", "b", 1.5).translation, 1.5, 0, 0);
    expectVec(tf.lookup("a", "b", 2.5).translation, 2.5, 0, 0);
    expect(tf.history("b")?.samples).toBe(3);
    tf.setTransform("a", "b", 2, at(20), ID);
    expect(tf.history("b")?.samples).toBe(3);
    expectVec(tf.lookup("a", "b", 2).translation, 20, 0, 0);
  });

  test("a long stream stays bounded and keeps answering", () => {
    const tf = new TfBuffer({ cacheDurationS: 2 });
    for (let i = 0; i < 20000; i++) tf.setTransform("a", "b", i / 100, at(i / 100), ID);
    expect(tf.history("b")?.samples).toBeLessThanOrEqual(202);
    expectVec(tf.lookup("a", "b", 199).translation, 199, 0, 0);
  });

  test("the parent of a frame can change; each time follows the parent of its samples", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 0, at(50), ID, true);
    tf.setTransform("a", "c", 1, at(1), ID);
    tf.setTransform("a", "c", 2, at(2), ID);
    tf.setTransform("b", "c", 3, at(100), ID);
    tf.setTransform("b", "c", 4, at(101), ID);
    expect(tf.parentOf("c")).toBe("b");
    expectVec(tf.lookup("a", "c", 1.5).translation, 1.5, 0, 0);
    expectVec(tf.lookup("b", "c", 3.5).translation, 100.5, 0, 0);
    // Between the last sample under "a" and the first under "b" the nearer sample holds.
    expectVec(tf.lookup("a", "c", 2.2).translation, 2, 0, 0);
    expectVec(tf.lookup("b", "c", 2.8).translation, 100, 0, 0);
    expect(tf.edges().find((e) => e.child === "c")?.parent).toBe("b");
  });

  test("clear forgets everything", () => {
    const tf = new TfBuffer();
    tf.setTransform("a", "b", 1, at(1), ID);
    tf.clear();
    expect(tf.frames()).toEqual([]);
    expect(() => tf.lookup("a", "b")).toThrow(TfFrameNotFoundError);
  });
});

describe("updates", () => {
  test("listeners fire once per message and version counts accepted data", () => {
    const tf = new TfBuffer();
    let calls = 0;
    const off = tf.onUpdate(() => calls++);
    const v0 = tf.version;
    const msg: TfMessageLike = {
      transforms: [
        { header: { stamp: { sec: 1, nanosec: 0 }, frame_id: "a" }, child_frame_id: "b", transform: { translation: at(1), rotation: ID } },
        { header: { stamp: { sec: 1, nanosec: 0 }, frame_id: "b" }, child_frame_id: "c", transform: { translation: at(1), rotation: ID } },
      ],
    };
    expect(tf.addMessage(msg)).toBe(2);
    expect(calls).toBe(1);
    expect(tf.version).toBe(v0 + 1);
    expect(tf.addMessage({ transforms: [] })).toBe(0);
    expect(calls).toBe(1);
    off();
    tf.setTransform("a", "d", 1, at(0), ID);
    expect(calls).toBe(1);
  });
});

describe("TFMessage decoded by the codec from the captured fixture", () => {
  const codecs = createCodecs(standardRegistry());
  const payload = new Uint8Array(readFileSync(new URL("../fixtures/cdr/tf_message.cdr", import.meta.url)));
  const message = codecs.decode<TfMessageLike>("tf2_msgs/msg/TFMessage", payload);

  test("every transform of the capture is accepted and the chain world to link5 resolves", () => {
    const tf = new TfBuffer();
    expect(tf.addMessage(message)).toBe(message.transforms.length);
    expect(tf.frames()).toEqual(["world", "link0", "link1", "link2", "link3", "link4", "link5"]);
    expect(tf.parentOf("link5")).toBe("link4");
    const first = message.transforms[0]!;
    const stamp0 = first.header.stamp.sec + first.header.stamp.nanosec * 1e-9;
    // Each edge has one sample, at its own stamp; the one time all of them can be asked at does not exist.
    expect(() => tf.lookup("world", "link5")).toThrow(TfExtrapolationError);
    // Edge by edge, at its own stamp, the decoded numbers come back.
    const l1 = message.transforms[1]!;
    const t = tf.lookup("link0", "link1", l1.header.stamp.sec + l1.header.stamp.nanosec * 1e-9);
    expectVec(t.translation, l1.transform.translation.x, l1.transform.translation.y, l1.transform.translation.z);
    expect(tf.lookup("world", "link0", stamp0).stamp).toBe(stamp0);
  });

  test("as static transforms the whole chain resolves at any time and sums the translations", () => {
    const tf = new TfBuffer();
    tf.addMessage(message, true);
    const t = tf.lookup("world", "link5", 1234);
    const sum = message.transforms.reduce((a, m) => ({ x: a.x + m.transform.translation.x, y: a.y + m.transform.translation.y }), { x: 0, y: 0 });
    expectVec(t.translation, sum.x, sum.y, 0);
    expect(tf.lookup("link5", "world").stamp).toBe(0);
    expect(tf.edges().every((e) => e.isStatic)).toBe(true);
  });
});

describe("hot path", () => {
  test("lookups into a reused output allocate nothing the collector sees", async () => {
    const tf = new TfBuffer();
    tf.setTransform("map", "odom", 0, at(1), aboutZ(0.3), true);
    // Even stamps are samples and odd lookup times lie between them. Small integers are passed
    // without boxing, so what the collector sees comes from the buffer.
    for (let i = 0; i <= 100; i += 2) {
      tf.setTransform("odom", "base", i, at(i / 10), aboutZ(i / 50));
      tf.setTransform("base", "arm", i, at(0, i / 10), aboutZ(-i / 70));
    }
    tf.setTransform("base", "laser", 0, at(0.2), ID, true);
    const out = createTransform();
    let ok = 0;
    const run = (n: number): void => {
      for (let i = 0; i < n; i++) {
        if (tf.tryLookup("map", "arm", 1 + 2 * (i % 49), out)) ok++;
        if (tf.tryLookup("laser", "arm", LATEST, out)) ok++;
        if (tf.canTransform("arm", "map", 51)) ok++;
        if (!tf.tryLookup("map", "arm", 1001, out)) ok++;
      }
    };
    // Optimising compilers take time under load, and the interpreter boxes numbers, so the claim is about
    // the steady state: within a bounded number of rounds, several in a row are collection-free.
    let collections = 0;
    const obs = new PerformanceObserver((list) => {
      collections += list.getEntries().length;
    });
    obs.observe({ entryTypes: ["gc"] });
    let quiet = 0;
    let rounds = 0;
    while (quiet < 3 && rounds < 40) {
      collections = 0;
      obs.takeRecords();
      run(300000);
      await new Promise((r) => setTimeout(r, 30));
      collections += obs.takeRecords().length;
      quiet = collections === 0 ? quiet + 1 : 0;
      rounds++;
    }
    obs.disconnect();
    expect(ok).toBeGreaterThan(1_000_000);
    expect(quiet).toBe(3);
  });
});

function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("did not throw");
}
