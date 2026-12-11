// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The viz arm's page: the library's viewer, in the main thread or in a Worker. What it shows depends
// on `scene`:
//   image   the image stream through the benchmark's counter display (paint-latency, ui-contention);
//   soak    the image, the point cloud with the library's PointCloud2 display, and joint states that
//           are subscribed and decoded (memory-soak);
//   nav2    the displays of a Nav2 session on Nav2's topics (a map, two costmaps, a scan, a plan, the
//           footprint, markers and TF);
//   manual  nothing: the harness adds and removes displays through `window.__viz` (sustained-rate and
//           the screenshots of scripts/viz-screenshots.ts).
// With `background=nav2` the scenes `image` and `soak` also show the Nav2 displays behind the image.
// With `panel=1` and scene `image` the page shows the image stream in the library's 2D image panel
// (in the same mode) instead of the viewer's counter display; the harness can also add panels next to
// the viewer through `window.__viz.addPanel`. `setTool`, `toolEvents` and `subscribe`/`received` let a
// test drive the interaction tools and read what they publish through a subscription of the page's own.
// Latency is measured from outside, from the screen, so the page only reports readiness. With
// `contention=1` the main thread also runs heavy synthetic work (a busy loop for most of every
// period), which is what the viewer's mode has to cope with in `ui-contention`.

import { createViewer, type CreatedViewer } from "../../src/viz/create.js";
import { createImagePanel, type DisplayHandle, type ImagePanelApi, type ToolEvent, type ToolOptions } from "../../src/viz/index.js";
import { connectNode } from "../../src/viz/viewer.js";
import type { Node } from "../../src/ros/index.js";
import { benchRegistry } from "./viz-display.js";

interface VizApi {
  ready: boolean;
  error: string | null;
  stats(): Promise<Record<string, unknown>>;
  /** JS heap of the Worker in Worker mode (the page's own is measured by the harness), null elsewhere. */
  workerHeapBytes(): Promise<number | null>;
  addDisplay(type: string, options?: Record<string, unknown>): number;
  removeDisplay(id: number): void;
  /** Merges options into a display added with `addDisplay`. */
  setDisplayOptions(id: number, options: Record<string, unknown>): void;
  setView(view: Record<string, unknown>): void;
  /** The view as the viewer reports it (in Worker mode as last mirrored from the Worker). */
  getView(): Record<string, unknown>;
  /** The origin of `source` in `target`, from the viewer's TF buffer (in its Worker in Worker mode). */
  frameOrigin(target: string, source: string): Promise<{ x: number; y: number; z: number } | null>;
  /** Disposes the viewer, which releases its GL context. */
  dispose(): void;
  /** How many times the user's input dropped the followed frame. */
  followDrops(): number;
  setFixedFrame(frame: string): void;
  renderNow(): Promise<void>;
  /** Adds an image panel on a canvas in the corner of the page; returns its id. */
  addPanel(options: Record<string, unknown>): Promise<number>;
  removePanel(id: number): void;
  setTool(tool: ToolOptions | null): void;
  /** What the tools have published, in order. */
  toolEvents(): ToolEvent[];
  /** Subscribes in the page's own session (main thread), for tests of what a tool publishes. */
  subscribe(topic: string, type: string): Promise<void>;
  /** The messages received on a topic by `subscribe`, as JSON values. */
  received(topic: string): unknown[];
  /** The size of the canvas the viewer or panel draws on, in CSS pixels. */
  canvasSize(): { width: number; height: number };
}

declare global {
  interface Window {
    __viz?: VizApi;
  }
}
export type { VizApi };

const params = new URLSearchParams(location.search);
/** The ROS domain of the sessions the page opens (`domain` parameter, default 0). */
const domainId = Number(params.get("domain") ?? "0");
const wanted = params.get("mode") === "worker" ? "worker" : "main";
const scene = params.get("scene") ?? "image";
const contention = params.get("contention") === "1";
const busyMs = Number(params.get("busy") ?? "80");
const periodMs = Number(params.get("period") ?? "100");
const streams = (params.get("streams") ?? "bench/image:image").split(",").map((s) => s.split(":") as [string, string]);

const load = { periods: 0, busyMs: 0, longestMs: 0 };
let sink = 0;

function burn(): void {
  const t0 = performance.now();
  let x = sink;
  while (performance.now() - t0 < busyMs) for (let i = 0; i < 1000; i++) x += Math.sqrt(i + x);
  sink = x;
  const spent = performance.now() - t0;
  load.periods++;
  load.busyMs += spent;
  if (spent > load.longestMs) load.longestMs = spent;
  setTimeout(burn, Math.max(0, periodMs - busyMs));
}

const api: VizApi = {
  ready: false,
  error: null,
  stats: async () => ({}),
  workerHeapBytes: async () => null,
  addDisplay: () => -1,
  removeDisplay: () => undefined,
  setDisplayOptions: () => undefined,
  setView: () => undefined,
  getView: () => ({}),
  frameOrigin: async () => null,
  followDrops: () => 0,
  dispose: () => undefined,
  setFixedFrame: () => undefined,
  renderNow: async () => undefined,
  addPanel: async () => -1,
  removePanel: () => undefined,
  setTool: () => undefined,
  toolEvents: () => [],
  subscribe: async () => undefined,
  received: () => [],
  canvasSize: () => ({ width: 0, height: 0 }),
};
window.__viz = api;

/** The displays of a Nav2 session, on Nav2's topic names. */
const NAV2: [string, Record<string, unknown>][] = [
  ["grid", { cells: 40, cellSize: 1, color: 0x444444 }],
  ["map", { topic: "/map", scheme: "map", alpha: 1 }],
  ["map", { topic: "/global_costmap/costmap", scheme: "costmap", alpha: 0.6 }],
  ["map", { topic: "/local_costmap/costmap", scheme: "costmap", alpha: 0.8 }],
  ["laser-scan", { topic: "/scan", size: 0.05, sizeMetres: true, color: 0xff3030 }],
  ["path", { topic: "/plan", color: 0x19ff00, width: 0.05 }],
  ["polygon", { topic: "/local_costmap/published_footprint", color: 0xffee00, width: 0.03 }],
  ["marker-array", { topic: "/markers" }],
  ["tf", {}],
];

const panelParam = params.get("panel") === "1";
const toolEvents: ToolEvent[] = [];
const panels = new Map<number, { api: ImagePanelApi; canvas: HTMLCanvasElement }>();
const received = new Map<string, unknown[]>();
let pageNode: Node | null = null;

/** The panel worker of the panel variants: the library's panel host. */
const panelWorker = (): Worker => new Worker(new URL("./panel-worker.ts", import.meta.url), { type: "module" });

async function makePanel(canvas: HTMLCanvasElement, options: Record<string, unknown>): Promise<ImagePanelApi> {
  return createImagePanel({
    canvas,
    url: params.get("ws") ?? "",
    domainId,
    mode: wanted,
    ...(wanted === "worker" ? { worker: panelWorker } : {}),
    onError: (e) => {
      console.error(e);
      api.error = String(e);
    },
    ...options,
  });
}

async function mainPanel(): Promise<void> {
  // The image stream in the 2D panel, filling the page.
  const canvas = document.getElementById("c") as HTMLCanvasElement;
  const topic = `/${streams.find(([, type]) => type === "image")?.[0] ?? "bench/image"}`;
  const panel = await makePanel(canvas, { topic, fit: "stretch" });
  if (panel.mode !== wanted) throw new Error(`wanted ${wanted} mode but the panel is in ${panel.mode} mode: ${panel.fallbackReason}`);
  api.stats = async () => ({ mode: panel.mode, fallbackReason: panel.fallbackReason, panel: await panel.getStats(), offscreenCanvas: typeof OffscreenCanvas !== "undefined" });
  api.workerHeapBytes = async () => (panel.mode === "worker" ? (((await panel.getStats()) as { heapBytes?: number | null }).heapBytes ?? null) : null);
  api.canvasSize = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  if (contention) setTimeout(burn, 0);
  api.ready = true;
}

async function main(): Promise<void> {
  if (panelParam && scene === "image") return mainPanel();
  const canvas = document.getElementById("c") as HTMLCanvasElement;
  let followDrops = 0;
  const viewer: CreatedViewer = await createViewer({
    onToolEvent: (e) => toolEvents.push(e),
    onFollowChange: () => followDrops++,
    canvas,
    url: params.get("ws") ?? "",
    domainId,
    mode: wanted,
    fixedFrame: "map",
    view: { mode: "topdown", scale: 70 },
    ...(wanted === "main" ? { registry: benchRegistry() } : { worker: () => new Worker(new URL("./viz-worker.ts", import.meta.url), { type: "module" }) }),
    onError: (e) => {
      console.error(e);
      api.error = String(e);
    },
  });
  if (viewer.mode !== wanted) throw new Error(`wanted ${wanted} mode but the viewer is in ${viewer.mode} mode: ${viewer.fallbackReason}`);
  const handles = new Map<number, DisplayHandle>();
  api.addDisplay = (type, options = {}) => {
    const h = viewer.addDisplay(type, options);
    handles.set(h.id, h);
    return h.id;
  };
  api.removeDisplay = (id) => {
    handles.get(id)?.remove();
    handles.delete(id);
  };
  api.setDisplayOptions = (id, options) => handles.get(id)?.setOptions(options);
  api.setView = (view) => viewer.setView(view);
  api.getView = () => viewer.getView() as unknown as Record<string, unknown>;
  api.followDrops = () => followDrops;
  api.dispose = () => viewer.dispose();
  api.frameOrigin = async (target, source) => {
    try {
      return (await viewer.lookupTransform(target, source)).translation;
    } catch {
      return null;
    }
  };
  api.setFixedFrame = (frame) => viewer.setFixedFrame(frame);
  api.renderNow = () => viewer.renderNow();
  api.setTool = (tool) => viewer.setTool(tool);
  api.toolEvents = () => toolEvents.slice();
  api.canvasSize = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  api.addPanel = async (options) => {
    const el = document.createElement("canvas");
    el.style.cssText = "position:fixed;right:8px;bottom:8px;width:320px;height:240px;border:1px solid #888;background:#000";
    document.body.appendChild(el);
    const id = panels.size === 0 ? 1 : Math.max(...panels.keys()) + 1;
    panels.set(id, { api: await makePanel(el, options), canvas: el });
    return id;
  };
  api.removePanel = (id) => {
    const p = panels.get(id);
    if (!p) return;
    p.api.dispose();
    p.canvas.remove();
    panels.delete(id);
  };
  api.subscribe = async (topic, type) => {
    if (!pageNode) pageNode = (await connectNode(params.get("ws") ?? "", "viz_page_probe", undefined, domainId)).node;
    const list: unknown[] = [];
    received.set(topic, list);
    pageNode.createSubscription<unknown>(topic, type, (m) => list.push(JSON.parse(JSON.stringify(m, (_k, v: unknown) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : typeof v === "bigint" ? Number(v) : v)))));
  };
  api.received = (topic) => (received.get(topic) ?? []).slice();

  // The displays of a Nav2 session, on Nav2's topic names. The two large latched maps are requested one after the other.
  const addNav2 = async (): Promise<void> => {
    for (const [type, options] of NAV2) {
      viewer.addDisplay(type, options);
      if (type === "map") await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  };
  if (scene === "image" || scene === "soak") {
    if (params.get("background") === "nav2") await addNav2();
    for (const [topic, type] of streams) {
      if (type === "image") viewer.addDisplay("counter-image", { topic: `/${topic}` });
      else if (type === "pointcloud") viewer.addDisplay("point-cloud", { topic: `/${topic}`, colorBy: "intensity", size: 2 });
      else if (type === "joint_state") viewer.addDisplay("joint-state-sink", { topic: `/${topic}` });
    }
  } else if (scene === "nav2") {
    await addNav2();
  }

  api.stats = async () => ({
    ...(await viewer.getStats()),
    panels: await Promise.all([...panels.entries()].map(async ([id, p]) => ({ id, ...(await p.api.getStats()) }))),
    mode: viewer.mode,
    fallbackReason: viewer.fallbackReason,
    contention: contention ? { configuredBusyMs: busyMs, periodMs, periods: load.periods, busyMs: load.busyMs, longestMs: load.longestMs } : null,
    offscreenCanvas: typeof OffscreenCanvas !== "undefined",
  });
  api.workerHeapBytes = async () => {
    if (viewer.mode !== "worker") return null;
    const s = (await viewer.getStats()) as { heapBytes?: number };
    return s.heapBytes ?? null;
  };
  // Both modes show the first frame before the run starts: the harness waits for it.
  await viewer.renderNow();
  if (contention) setTimeout(burn, 0);
  api.ready = true;
}

main().catch((e: unknown) => {
  api.error = String(e);
});
