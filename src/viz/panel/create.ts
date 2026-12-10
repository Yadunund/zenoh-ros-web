// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Node } from "../../ros/index.js";
import { workerModeUnavailable, DEFAULT_MODE } from "../create.js";
import { connectNode } from "../viewer.js";
import { serializableOptions } from "../worker/proxy.js";
import { ImagePanel, type ImagePanelOptions, type PanelStats } from "./image-panel.js";
import type { FromPanelWorker, ToPanelWorker } from "./protocol.js";

/** Options of `createImagePanel`. */
export interface CreateImagePanelOptions extends ImagePanelOptions {
  /** The canvas to draw on. Size it with CSS. */
  canvas: HTMLCanvasElement;
  /** `auto` (default) uses the viewer's default mode and falls back to the main thread where Workers with OffscreenCanvas and WebGL are not available. */
  mode?: "auto" | "main" | "worker";
  /** Router WebSocket endpoint. The panel opens its own session and node, in the thread that draws. */
  url?: string;
  /** The ROS domain id of the session the panel opens from `url`, in either mode; default 0. */
  domainId?: number;
  /** Main-thread mode: an existing node to subscribe through. */
  node?: Node;
  /** The name of the node the panel creates; default `zenoh_ros_web_panel`. */
  nodeName?: string;
  /** Worker mode: the Worker to run the panel in, or a function that makes it. Default: the library's panel Worker. */
  worker?: Worker | (() => Worker);
  /** Receives errors raised by the panel. */
  onError?: (error: Error) => void;
}

/** What both panel modes offer. */
export interface ImagePanelApi {
  /** Where the panel renders. */
  readonly mode: "main" | "worker";
  /** Why the panel is in main-thread mode when Worker mode was wanted; null otherwise. */
  readonly fallbackReason: string | null;
  /** Subscribes to another topic, or to none for null. */
  setTopic(topic: string | null): void;
  /** Merges new options. */
  setOptions(options: Record<string, unknown>): void;
  /** Counts of the messages handled, the uploads and the decoder. */
  getStats(): Promise<PanelStats>;
  /** Closes the panel and releases the GPU context, the subscription and the connection the panel opened. */
  dispose(): void;
}

function makeWorker(opts: CreateImagePanelOptions): Worker {
  if (typeof opts.worker === "function") return opts.worker();
  if (opts.worker) return opts.worker;
  return new Worker(new URL("./worker-entry.js", import.meta.url), { type: "module" });
}

/**
 * Creates an image panel on a canvas, in the main thread or in a Worker, with the same API. Resolves
 * once the panel is drawing and, when `url` is given, connected. The canvas follows its CSS size.
 */
export async function createImagePanel(opts: CreateImagePanelOptions): Promise<ImagePanelApi> {
  const requested = opts.mode ?? "auto";
  let mode: "main" | "worker" = requested === "auto" ? DEFAULT_MODE : requested;
  let fallbackReason: string | null = null;
  if (mode === "worker") {
    if (opts.node) {
      if (requested === "worker") throw new Error('the "node" option needs main-thread mode');
      mode = "main";
      fallbackReason = 'the "node" option needs main-thread mode';
    } else {
      fallbackReason = workerModeUnavailable(opts.canvas);
      if (fallbackReason) mode = "main";
    }
  }
  const { canvas, mode: _m, url, node: givenNode, nodeName, domainId, worker: _w, onError, ...options } = opts;
  void _m;
  void _w;
  const fail = onError ?? ((e: Error) => console.error(e));
  const observe = (resize: (w: number, h: number, pr: number) => void): (() => void) => {
    const size = (): void => resize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height, window.devicePixelRatio || 1);
    const observer = new ResizeObserver(size);
    observer.observe(canvas);
    return () => observer.disconnect();
  };
  if (mode === "main") {
    let node = givenNode ?? null;
    let close: (() => void) | null = null;
    if (!node && url) {
      const conn = await connectNode(url, nodeName ?? "zenoh_ros_web_panel", (m) => console.warn(m), domainId ?? 0);
      node = conn.node;
      close = conn.close;
    }
    const panel = new ImagePanel(canvas, options, { node, onError: fail });
    panel.resize(canvas.clientWidth || canvas.width, canvas.clientHeight || canvas.height, window.devicePixelRatio || 1);
    const stop = observe((w, h, pr) => panel.resize(w, h, pr));
    return {
      mode: "main",
      fallbackReason,
      setTopic: (t) => panel.setTopic(t),
      setOptions: (o) => panel.setOptions(o),
      getStats: async () => panel.stats(),
      dispose: () => {
        stop();
        panel.dispose();
        close?.();
      },
    };
  }
  if (!url) throw new Error("an image panel in Worker mode needs a url");
  const worker = makeWorker(opts);
  const offscreen = canvas.transferControlToOffscreen();
  const pending = new Map<number, (s: PanelStats) => void>();
  let nextReq = 1;
  let disposed = false;
  let resolveReady!: () => void;
  let rejectReady!: (e: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  worker.onmessage = (e: MessageEvent<FromPanelWorker>) => {
    const m = e.data;
    if (m.type === "ready") resolveReady();
    else if (m.type === "error") {
      const err = new Error(m.message);
      err.name = m.name;
      rejectReady(err);
      fail(err);
    } else if (m.type === "stats") {
      pending.get(m.req)?.(m.stats);
      pending.delete(m.req);
    } else if (m.type === "disposed") worker.terminate();
  };
  worker.onerror = (e) => {
    const err = new Error(e.message || "the panel Worker failed");
    rejectReady(err);
    fail(err);
  };
  const send = (m: ToPanelWorker, transfer: Transferable[] = []): void => {
    if (!disposed) worker.postMessage(m, transfer);
  };
  send(
    {
      type: "init",
      canvas: offscreen,
      width: canvas.clientWidth || canvas.width,
      height: canvas.clientHeight || canvas.height,
      pixelRatio: window.devicePixelRatio || 1,
      url,
      nodeName: nodeName ?? "zenoh_ros_web_panel",
      domainId: domainId ?? 0,
      options: serializableOptions(options) as ImagePanelOptions,
    },
    [offscreen],
  );
  const stop = observe((width, height, pixelRatio) => send({ type: "resize", width, height, pixelRatio }));
  await ready;
  return {
    mode: "worker",
    fallbackReason: null,
    setTopic: (topic) => send({ type: "setTopic", topic }),
    setOptions: (o) => send({ type: "setOptions", options: serializableOptions(o) }),
    getStats: () =>
      new Promise<PanelStats>((resolve, reject) => {
        if (disposed) return reject(new Error("the panel was disposed"));
        const req = nextReq++;
        pending.set(req, resolve);
        send({ type: "stats", req });
      }),
    dispose: () => {
      if (disposed) return;
      stop();
      send({ type: "dispose" });
      disposed = true;
      setTimeout(() => worker.terminate(), 2000);
    },
  };
}
