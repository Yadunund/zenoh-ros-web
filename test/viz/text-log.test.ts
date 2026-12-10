// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The text-log display: the line buffer, the box layout in the shader's uniforms, the drawing with a
// 2D canvas (a recording stand-in for OffscreenCanvas), and subscriptions through a node, volatile
// and transient local.

import type { Mesh, ShaderMaterial, Vector2 } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createNode, QoS } from "../../src/ros/index.js";
import { createDefaultRegistry, DisplayHost, pushLogText, TextLogDisplay } from "../../src/viz/index.js";
import { cornerAnchor, MAX_LOG_LINE_CHARS } from "../../src/viz/builtin/text-log.js";
import { MemoryRouter } from "../ros/memory-transport.js";

const meshOf = (d: TextLogDisplay): Mesh => (d as unknown as { mesh: Mesh }).mesh;
const uniform = <T>(d: TextLogDisplay, name: string): T => (meshOf(d).material as ShaderMaterial).uniforms[name]!.value as T;
const frame = { nowMs: 0, tfVersion: 0, fixedFrame: "map" };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function stubCanvas(): { drawn: string[][]; fills: string[]; sizes: [number, number][] } {
  const rec = { drawn: [] as string[][], fills: [] as string[], sizes: [] as [number, number][] };
  class FakeCanvas {
    constructor(
      public width: number,
      public height: number,
    ) {
      rec.sizes.push([width, height]);
    }
    getContext(): unknown {
      let current: string[] = [];
      const ctx = {
        font: "",
        textBaseline: "",
        textAlign: "",
        strokeStyle: "",
        lineWidth: 1,
        set fillStyle(v: string) {
          rec.fills.push(v);
        },
        measureText: (t: string) => ({ width: t.length * 8 }),
        fillText: (t: string) => {
          current.push(t);
        },
        fillRect: () => undefined,
        clearRect: () => {
          if (current.length > 0) rec.drawn.push(current);
          current = [];
          rec.drawn.push(current);
        },
        beginPath: () => undefined,
        moveTo: () => undefined,
        lineTo: () => undefined,
        stroke: () => undefined,
      };
      return ctx;
    }
  }
  vi.stubGlobal("OffscreenCanvas", FakeCanvas);
  return rec;
}

afterEach(() => vi.unstubAllGlobals());

describe("pushLogText", () => {
  test("puts the newest at the front, splits lines in order, ignores a trailing break and keeps at most max", () => {
    const lines: string[] = [];
    pushLogText(lines, "a", 3);
    pushLogText(lines, "b1\nb2\n", 3);
    expect(lines).toEqual(["b1", "b2", "a"]);
    pushLogText(lines, "c", 3);
    expect(lines).toEqual(["c", "b1", "b2"]);
    pushLogText(lines, "x\r\ny\r\nz\r\nw", 3);
    expect(lines).toEqual(["x", "y", "z"]);
    pushLogText(lines, "", 3);
    expect(lines).toEqual(["", "x", "y"]);
  });

  test("cuts a line at the character limit", () => {
    const lines = pushLogText([], "x".repeat(MAX_LOG_LINE_CHARS + 50), 2);
    expect(lines[0]).toHaveLength(MAX_LOG_LINE_CHARS);
  });
});

describe("TextLogDisplay", () => {
  test("is registered as text-log", () => {
    expect(createDefaultRegistry().create("text-log", {})).toBeInstanceOf(TextLogDisplay);
  });

  test("keeps the latest N lines newest first, redraws once per frame, and hides the box until a line exists", () => {
    const rec = stubCanvas();
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new TextLogDisplay({ lines: 3, fontSize: 10, width: 200 });
    h.add(d);
    expect(meshOf(d).visible).toBe(false);
    for (const t of ["one", "two", "three", "four"]) d.feed({ data: t });
    expect(d.shown).toEqual(["four", "three", "two"]);
    expect(d.redraws).toBe(0);
    d.update(frame);
    d.update(frame);
    expect(d.redraws).toBe(1);
    expect(meshOf(d).visible).toBe(true);
    expect(rec.drawn.at(-1)).toEqual(expect.any(Array));
    expect(rec.drawn.flat()).toEqual(["four", "three", "two"]);
    expect(rec.sizes.at(-1)).toEqual([400, Math.ceil(3 * 10 * 1.3 + 12) * 2]);
    h.dispose();
  });

  test("cuts a line wider than the box with an ellipsis", () => {
    const rec = stubCanvas();
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new TextLogDisplay({ lines: 1, width: 120 });
    h.add(d);
    d.feed({ data: "a very long line of log text that does not fit" });
    d.update(frame);
    const text = rec.drawn.flat()[0] as string;
    expect(text.endsWith("…")).toBe(true);
    expect(text.length * 8).toBeLessThanOrEqual((120 - 12) * 2);
    h.dispose();
  });

  test("the corner, margin and size reach the shader's uniforms; fewer lines trim the buffer and resize the box", () => {
    stubCanvas();
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new TextLogDisplay({ corner: "bottom-right", margin: 20, lines: 4, width: 300 });
    h.add(d);
    expect(uniform<Vector2>(d, "uAnchor").toArray()).toEqual([1, -1]);
    expect(uniform<number>(d, "uMargin")).toBe(20);
    expect(uniform<Vector2>(d, "uSize").x).toBe(300);
    const tall = uniform<Vector2>(d, "uSize").y;
    for (const t of ["a", "b", "c", "d"]) d.feed({ data: t });
    d.setOptions({ lines: 2, corner: "top-left" });
    expect(d.shown).toEqual(["d", "c"]);
    expect(uniform<Vector2>(d, "uSize").y).toBeLessThan(tall);
    expect(uniform<Vector2>(d, "uAnchor").toArray()).toEqual([-1, 1]);
    expect(cornerAnchor("bottom-left")).toEqual([-1, -1]);
    expect(cornerAnchor("top-right")).toEqual([1, 1]);
    h.dispose();
  });

  test("keeps its lines and draws nothing where there is no 2D canvas", () => {
    const h = new DisplayHost({ fixedFrame: "map" });
    const d = new TextLogDisplay({ lines: 2 });
    h.add(d);
    d.feed({ data: "hello" });
    d.update(frame);
    expect(d.shown).toEqual(["hello"]);
    expect(d.redraws).toBe(0);
    h.dispose();
  });

  test("subscribes to std_msgs/String through the node and counts the messages", async () => {
    stubCanvas();
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "talker" }).createPublisher("/log", "std_msgs/msg/String");
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const d = new TextLogDisplay({ topic: "/log", lines: 2 });
    h.add(d);
    await sleep(30);
    for (const t of ["a", "b", "c"]) pub.publish({ data: t });
    await sleep(30);
    expect(d.shown).toEqual(["c", "b"]);
    expect(d.stats().messages).toBe(3);
    h.dispose();
  });

  test("transientLocal receives the latest lines a publisher latched, newest first; a volatile display does not", async () => {
    stubCanvas();
    const router = new MemoryRouter();
    const pub = createNode(router.connect(), { name: "latch" }).createPublisher("/notes", "std_msgs/msg/String", { qos: { ...QoS.transientLocal, depth: 3 } });
    for (const t of ["n1", "n2", "n3", "n4"]) pub.publish({ data: t });
    await sleep(30);
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const latched = new TextLogDisplay({ topic: "/notes", lines: 3, transientLocal: true });
    const volatile = new TextLogDisplay({ topic: "/notes", lines: 3 });
    h.add(latched);
    h.add(volatile);
    await sleep(60);
    expect(latched.shown).toEqual(["n4", "n3", "n2"]);
    expect(volatile.shown).toEqual([]);
    h.dispose();
  });

  test("changing transientLocal or the topic resubscribes", async () => {
    stubCanvas();
    const router = new MemoryRouter();
    const node = createNode(router.connect(), { name: "latch" });
    const pub = node.createPublisher("/notes", "std_msgs/msg/String", { qos: QoS.transientLocal });
    const other = node.createPublisher("/other", "std_msgs/msg/String");
    pub.publish({ data: "latched" });
    await sleep(20);
    const h = new DisplayHost({ fixedFrame: "map", node: createNode(router.connect(), { name: "viewer" }) });
    const d = new TextLogDisplay({ topic: "/notes" });
    h.add(d);
    await sleep(30);
    expect(d.shown).toEqual([]);
    d.setOptions({ transientLocal: true });
    await sleep(60);
    expect(d.shown).toEqual(["latched"]);
    d.setTopic("/other");
    await sleep(30);
    other.publish({ data: "fresh" });
    await sleep(30);
    expect(d.shown[0]).toBe("fresh");
    h.dispose();
  });
});
