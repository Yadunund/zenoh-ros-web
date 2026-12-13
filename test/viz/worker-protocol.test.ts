// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { BoxGeometry, Mesh, MeshBasicMaterial } from "three";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("three", async (importOriginal) => {
  const three = await importOriginal<typeof import("three")>();
  class FakeWebGLRenderer {
    render(): void {}
    setSize(): void {}
    setPixelRatio(): void {}
    dispose(): void {}
    forceContextLoss(): void {}
  }
  return { ...three, WebGLRenderer: FakeWebGLRenderer };
});

import { ObjectDisplay, type FollowTarget, type SelectToolEvent, type MeasureToolEvent, type ToolEvent, type ViewInput } from "../../src/viz/index.js";
import type { FromWorker, ToWorker } from "../../src/viz/worker/protocol.js";
import { serveViewer, type WorkerScope } from "../../src/viz/worker/host.js";
import { WorkerViewer } from "../../src/viz/worker/proxy.js";

type Listener = (e: unknown) => void;

class FakeCanvas {
  readonly listeners = new Map<string, Listener[]>();
  clientWidth = 400;
  clientHeight = 300;
  tabIndex = -1;
  private attrs = new Set<string>();
  hasAttribute(n: string): boolean {
    return this.attrs.has(n);
  }
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  emit(type: string, e: Record<string, unknown>): void {
    for (const f of this.listeners.get(type) ?? []) f({ preventDefault() {}, clientX: 0, clientY: 0, ...e });
  }
  getBoundingClientRect() {
    return { left: 10, top: 20 };
  }
  setPointerCapture(): void {}
  focus(): void {}
  transferControlToOffscreen() {
    return { offscreen: true };
  }
}

class FakeWorker {
  readonly sent: ToWorker[] = [];
  onmessage: ((e: { data: FromWorker }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  postMessage(m: ToWorker): void {
    this.sent.push(m);
  }
  terminate(): void {}
}

const windowListeners = new Map<string, Listener[]>();

beforeEach(() => {
  const g = globalThis as Record<string, unknown>;
  g["window"] = {
    devicePixelRatio: 1,
    matchMedia: () => ({ addEventListener() {}, removeEventListener() {} }),
    addEventListener: (t: string, f: Listener) => windowListeners.set(t, [...(windowListeners.get(t) ?? []), f]),
    removeEventListener: (t: string, f: Listener) => windowListeners.set(t, (windowListeners.get(t) ?? []).filter((x) => x !== f)),
  };
  g["ResizeObserver"] = class {
    observe(): void {}
    disconnect(): void {}
  };
});

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  delete g["window"];
  delete g["ResizeObserver"];
  windowListeners.clear();
});

describe("main thread side of Worker mode", () => {
  test("forwards pointer, double-click, wheel (deltaMode, pinch) and key events, and the view options", () => {
    const canvas = new FakeCanvas();
    const worker = new FakeWorker();
    const follows: (FollowTarget | null)[] = [];
    const viewer = new WorkerViewer({
      canvas: canvas as unknown as HTMLCanvasElement,
      worker: worker as unknown as Worker,
      url: null,
      nodeName: "n",
      domainId: 0,
      fixedFrame: "map",
      view: { controls: "rviz", follow: { frame: "base_link" } },
      background: null,
      antialias: false,
      tfCacheS: null,
      onError: () => {},
      onFollowChange: (f) => follows.push(f),
    });
    const init = worker.sent[0];
    expect(init).toMatchObject({ type: "init", view: { controls: "rviz", follow: { frame: "base_link" } } });
    expect(canvas.tabIndex).toBe(0);
    expect(viewer.getView()).toMatchObject({ controls: "rviz", follow: { frame: "base_link" } });

    const inputs = (): ViewInput[] => worker.sent.filter((m): m is Extract<ToWorker, { type: "input" }> => m.type === "input").map((m) => m.event);
    canvas.emit("dblclick", { clientX: 30, clientY: 50, button: 0, buttons: 0, shiftKey: false, ctrlKey: false, altKey: false, metaKey: true });
    canvas.emit("wheel", { clientX: 30, clientY: 50, deltaX: 1, deltaY: -3, deltaMode: 1, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false });
    for (const f of windowListeners.get("keydown") ?? []) f({ key: "Control", type: "keydown" });
    canvas.emit("wheel", { clientX: 30, clientY: 50, deltaX: 0, deltaY: -3, deltaMode: 0, ctrlKey: true, shiftKey: false, altKey: false, metaKey: false });
    canvas.emit("keydown", { type: "keydown", code: "KeyW", shiftKey: true, ctrlKey: false, altKey: false, metaKey: false });
    canvas.emit("blur", {});
    expect(inputs()).toEqual([
      { type: "dblclick", x: 20, y: 30, button: 0, buttons: 0, shift: false, ctrl: false, alt: false, meta: true },
      { type: "wheel", x: 20, y: 30, deltaX: 1, deltaY: -3, deltaMode: 1, pinch: true, shift: false, ctrl: true, alt: false, meta: false },
      { type: "wheel", x: 20, y: 30, deltaX: 0, deltaY: -3, deltaMode: 0, pinch: false, shift: false, ctrl: true, alt: false, meta: false },
      { type: "keydown", code: "KeyW", shift: true, ctrl: false, alt: false, meta: false },
      { type: "blur" },
    ]);

    viewer.setView({ controls: "rerun", follow: { frame: "odom" } });
    expect(worker.sent.at(-1)).toEqual({ type: "setView", view: { controls: "rerun", follow: { frame: "odom" } } });
    expect(viewer.getView().follow).toEqual({ frame: "odom" });

    worker.onmessage?.({ data: { type: "follow", follow: null } });
    expect(follows).toEqual([null]);
    expect(viewer.getView().follow).toBeNull();
    viewer.dispose();
  });
});

/** A stand-in for the transferred canvas: the renderer is faked, and the viewer listens for context loss on it. */
const CANVAS = { addEventListener: () => undefined, removeEventListener: () => undefined } as unknown as OffscreenCanvas;

describe("Worker side of Worker mode", () => {
  test("applies the view options and the forwarded input, and reports a dropped follow and the view", async () => {
    const posted: FromWorker[] = [];
    const scope: WorkerScope = { postMessage: (m) => posted.push(m), onmessage: null };
    serveViewer(undefined, scope);
    scope.onmessage?.({
      data: { type: "init", canvas: CANVAS, width: 800, height: 600, pixelRatio: 1, url: null, nodeName: "n", domainId: 0, fixedFrame: "map", view: { controls: "rerun", follow: { frame: "base_link" }, yaw: 0, pitch: 0.2 }, background: null, antialias: true, tfCacheS: null },
    });
    await vi.waitFor(() => expect(posted.some((m) => m.type === "ready")).toBe(true));
    const view = (): Extract<FromWorker, { type: "view" }>["view"] | undefined => [...posted].reverse().find((m): m is Extract<FromWorker, { type: "view" }> => m.type === "view")?.view;
    await vi.waitFor(() => expect(view()).toMatchObject({ controls: "rerun", follow: { frame: "base_link" } }));

    const send = (event: ViewInput): void => scope.onmessage?.({ data: { type: "input", event } });
    send({ type: "pointerdown", x: 10, y: 10, button: 0, buttons: 1, shift: false, ctrl: true, alt: false, meta: false });
    send({ type: "pointermove", x: 60, y: 10, button: 0, buttons: 1, shift: false, ctrl: true, alt: false, meta: false });
    await vi.waitFor(() => expect(posted).toContainEqual({ type: "follow", follow: null }));
    await vi.waitFor(() => expect(view()?.follow).toBeNull());
    expect(view()?.target.y).toBeLessThan(0);
    expect(posted.filter((m) => m.type === "follow")).toHaveLength(1);

    scope.onmessage?.({ data: { type: "setView", view: { controls: "rviz", follow: { frame: "x" } } } });
    await vi.waitFor(() => expect(view()).toMatchObject({ controls: "rviz", follow: { frame: "x" } }));
    scope.onmessage?.({ data: { type: "dispose" } });
  });
});

/** A display that owns a unit cube at the origin. */
class CubeDisplay extends ObjectDisplay {
  constructor() {
    super("cube");
    this.setObject(new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial()));
  }

  describePick(): { kind: "tf-frame"; frame: string } {
    return { kind: "tf-frame", frame: "cube" };
  }
}

describe("select and measure through the Worker protocol", () => {
  const press = (x: number, y: number): ViewInput => ({ type: "pointerdown", x, y, button: 0, buttons: 1, shift: false, ctrl: false });
  const release = (x: number, y: number): ViewInput => ({ type: "pointerup", x, y, button: 0, buttons: 0, shift: false, ctrl: false });

  test("the Worker picks under the cursor and reports the hit, a measurement and their clearing to the main thread", async () => {
    const posted: FromWorker[] = [];
    const scope: WorkerScope = { postMessage: (m) => posted.push(structuredClone(m)), onmessage: null };
    serveViewer((registry) => registry.registerDisplay("cube", () => new CubeDisplay()), scope);
    scope.onmessage?.({
      data: { type: "init", canvas: CANVAS, width: 200, height: 100, pixelRatio: 1, url: null, nodeName: "n", domainId: 0, fixedFrame: "map", view: { mode: "topdown", scale: 50, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } }, background: null, antialias: true, tfCacheS: null },
    });
    await vi.waitFor(() => expect(posted.some((m) => m.type === "ready")).toBe(true));
    const send = (m: ToWorker): void => scope.onmessage?.({ data: m });
    const input = (event: ViewInput): void => send({ type: "input", event });
    const events = (): ToolEvent[] => posted.filter((m): m is Extract<FromWorker, { type: "tool" }> => m.type === "tool").map((m) => m.event);
    send({ type: "addDisplay", id: 7, displayType: "cube", options: {} });
    send({ type: "request", req: 1, op: "render", args: [] });
    await vi.waitFor(() => expect(posted.some((m) => m.type === "response")).toBe(true));

    send({ type: "setTool", tool: { type: "select" } });
    input(press(100, 50));
    input(release(100, 50));
    const select = events()[0] as SelectToolEvent;
    expect(select).toMatchObject({ tool: "select", mode: "click", total: 1, hits: [{ displayId: 1, displayType: "cube", details: { kind: "tf-frame", frame: "cube" } }] });
    expect(select.hits[0]!.z).toBeCloseTo(0.5, 6);
    input({ type: "keydown", code: "Escape", shift: false, ctrl: false, alt: false, meta: false });
    expect(events()[1]).toMatchObject({ tool: "select", mode: "clear", hits: [] });

    send({ type: "setTool", tool: { type: "measure" } });
    input(press(100, 50));
    input(release(100, 50));
    input(press(200, 50));
    input(release(200, 50));
    const measure = events()[2] as MeasureToolEvent;
    expect(measure.tool).toBe("measure");
    expect(measure.start!.z).toBeCloseTo(0.5, 6);
    expect(measure.end!.z).toBe(0);
    expect(measure.distance).toBeCloseTo(Math.hypot(2, 0.5), 6);
    input({ type: "keydown", code: "Escape", shift: false, ctrl: false, alt: false, meta: false });
    expect(events()[3]).toEqual({ tool: "measure", frameId: "map", start: null, end: null, distance: null });
    send({ type: "dispose" });
  });

  test("the main thread hands the Worker's tool events to the caller, and sends the tool selection", () => {
    const canvas = new FakeCanvas();
    const worker = new FakeWorker();
    const received: ToolEvent[] = [];
    const viewer = new WorkerViewer({ canvas: canvas as unknown as HTMLCanvasElement, worker: worker as unknown as Worker, url: null, nodeName: "n", domainId: 0, fixedFrame: "map", view: {}, background: null, antialias: true, tfCacheS: null, onError: () => {}, onToolEvent: (e) => received.push(e) });
    viewer.setTool({ type: "select", maxHits: 5 });
    expect(worker.sent.at(-1)).toEqual({ type: "setTool", tool: { type: "select", maxHits: 5 } });
    const event: ToolEvent = { tool: "measure", frameId: "map", start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 4, z: 0 }, distance: 5 };
    worker.onmessage?.({ data: { type: "tool", event } });
    expect(received).toEqual([event]);
    viewer.dispose();
  });
});
