// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { OrthographicCamera, PerspectiveCamera, Scene } from "three";
import type { Node } from "../ros/index.js";
import type { FollowTarget, ViewOptions } from "./controls.js";
import type { Display } from "./display.js";
import { bindCanvas } from "./input.js";
import { showContextMenu, type ContextMenuHandle, type ContextMenuHandler } from "./menu.js";
import type { DisplayRegistry } from "./registry.js";
import type { TfBuffer } from "./tf/index.js";
import type { ToolEvent } from "./tools.js";
import { connectNode, Viewer, type FrameScheduler, type RendererLike, type ViewerApi } from "./viewer.js";
import { WorkerViewer } from "./worker/proxy.js";

/** Where a viewer renders: on the main thread or in a Worker. */
export type ViewerMode = "main" | "worker";

/**
 * The mode `createViewer` uses when the caller does not choose and the browser supports both.
 */
export const DEFAULT_MODE: ViewerMode = "worker";

/** Options of `createViewer`. */
export interface CreateViewerOptions {
  /** The canvas to draw on. Size it with CSS; the viewer follows its size. */
  canvas?: HTMLCanvasElement;
  /** An element to create a canvas in, filling it. Used when no canvas is given. */
  container?: HTMLElement;
  /** `auto` (default) uses `DEFAULT_MODE` and falls back to the main thread where Workers with OffscreenCanvas and WebGL are not available. */
  mode?: "auto" | ViewerMode;
  /** Router WebSocket endpoint (`ws://host:port`). The viewer opens its own session and node, in the thread that renders. Omit for a viewer with no ROS connection. */
  url?: string;
  /** The ROS domain id of the session the viewer opens from `url`, in either mode; default 0. */
  domainId?: number;
  /** The name of the node the viewer creates; default `zenoh_ros_web_viz`. */
  nodeName?: string;
  /** The frame the scene is drawn in; default `map`. */
  fixedFrame?: string;
  /** The initial camera view. */
  view?: ViewOptions;
  /** Background colour as 0xRRGGBB, or null for a transparent canvas; default 0x202020. */
  background?: number | null;
  /** Multisample antialiasing of the canvas; default true. False draws jagged edges but works around graphics drivers that lose objects from single frames. Not used with `renderer`. */
  antialias?: boolean;
  /** Seconds of history of each dynamic transform. */
  tfCacheS?: number;
  /** Worker mode: the Worker to run the viewer in, or a function that makes it. Default: the library's Worker with the built-in displays. */
  worker?: Worker | (() => Worker);
  /** Receives errors raised by displays and handlers. */
  onError?: (error: unknown, display?: Display) => void;
  /** Called when the user's input drops the followed frame (`view.follow`), in either mode: a pan, a fly key or a double click that refocuses. It receives null. */
  onFollowChange?: (follow: FollowTarget | null) => void;
  /** Called when an interaction tool has published (see `ViewerApi.setTool`). */
  onToolEvent?: (event: ToolEvent) => void;
  /**
   * Shows the context menus displays ask for (an interactive marker's menu), in either mode. Default: `showContextMenu`, a DOM menu over the
   * canvas at the pointer. The handler reports the choice through its `select` argument.
   */
  onContextMenu?: ContextMenuHandler;

  // Main-thread mode only: the viewer takes these instead of creating its own.
  /** Main-thread mode: the node displays subscribe through. */
  node?: Node;
  /** Main-thread mode: the scene to draw; the viewer adds one group to it. */
  scene?: Scene;
  /** Main-thread mode: the camera to drive. */
  camera?: PerspectiveCamera | OrthographicCamera;
  /** Main-thread mode: the renderer to draw with. */
  renderer?: RendererLike;
  /** Main-thread mode: the TF buffer. */
  tf?: TfBuffer;
  /** Main-thread mode: the display types. */
  registry?: DisplayRegistry;
  /** Main-thread mode: the frame scheduler. */
  scheduler?: FrameScheduler;
}

export interface CreatedViewer extends ViewerApi {
  /** Why the viewer is in main-thread mode when Worker mode was wanted; null otherwise. */
  readonly fallbackReason: string | null;
  /** The viewer on the main thread, for what only it can offer (the scene, the camera, the TF buffer); null in Worker mode. */
  readonly local: Viewer | null;
}

let workerSupport: string | null | undefined;

/** Why Worker mode is unavailable (no Worker, OffscreenCanvas or WebGL2 in OffscreenCanvas), or null when it is available. */
export function workerModeUnavailable(canvas?: HTMLCanvasElement): string | null {
  if (typeof Worker === "undefined") return "Worker is not available";
  if (typeof OffscreenCanvas === "undefined") return "OffscreenCanvas is not available";
  if (canvas && typeof canvas.transferControlToOffscreen !== "function") return "the canvas cannot be transferred to a Worker";
  if (workerSupport === undefined) {
    try {
      const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
      workerSupport = gl ? null : "WebGL2 is not available in an OffscreenCanvas";
      (gl?.getExtension("WEBGL_lose_context") as { loseContext(): void } | null | undefined)?.loseContext();
    } catch {
      workerSupport = "WebGL2 is not available in an OffscreenCanvas";
    }
  }
  return workerSupport;
}

function mainOnlyOption(opts: CreateViewerOptions): string | null {
  for (const key of ["node", "scene", "camera", "renderer", "tf", "registry", "scheduler"] as const) if (opts[key] !== undefined) return key;
  return null;
}

function canvasOf(opts: CreateViewerOptions): HTMLCanvasElement {
  if (opts.canvas) return opts.canvas;
  if (!opts.container) throw new Error("createViewer needs a canvas or a container");
  const canvas = document.createElement("canvas");
  canvas.style.cssText = "display:block;width:100%;height:100%";
  opts.container.appendChild(canvas);
  return canvas;
}

function makeWorker(opts: CreateViewerOptions): Worker {
  if (typeof opts.worker === "function") return opts.worker();
  if (opts.worker) return opts.worker;
  return new Worker(new URL("./worker-entry.js", import.meta.url), { type: "module" });
}

/**
 * Creates a viewer on a canvas, in the main thread or in a Worker, with the same API. Resolves
 * once it is rendering and, when `url` is given, connected. Worker mode needs a canvas the caller has not
 * drawn on, runs transport, ROS, decoding and rendering in the Worker, and takes its displays from the
 * Worker's registry; main-thread mode accepts the scene, camera, renderer, node, TF buffer and registry
 * of the caller.
 */
export async function createViewer(opts: CreateViewerOptions): Promise<CreatedViewer> {
  const requested = opts.mode ?? "auto";
  const wanted: ViewerMode = requested === "auto" ? DEFAULT_MODE : requested;
  const mainOnly = mainOnlyOption(opts);
  let fallbackReason: string | null = null;
  let mode: ViewerMode = wanted;
  if (wanted === "worker") {
    if (mainOnly) {
      if (requested === "worker") throw new Error(`the "${mainOnly}" option needs main-thread mode`);
      mode = "main";
      fallbackReason = `the "${mainOnly}" option needs main-thread mode`;
    } else {
      fallbackReason = workerModeUnavailable(opts.canvas);
      if (fallbackReason) mode = "main";
    }
  }
  return mode === "worker" ? createWorker(opts) : createMain(opts, fallbackReason);
}

async function createWorker(opts: CreateViewerOptions): Promise<CreatedViewer> {
  const canvas = canvasOf(opts);
  const viewer = new WorkerViewer({
    canvas,
    worker: makeWorker(opts),
    url: opts.url ?? null,
    nodeName: opts.nodeName ?? "zenoh_ros_web_viz",
    domainId: opts.domainId ?? 0,
    fixedFrame: opts.fixedFrame ?? "map",
    view: opts.view ?? {},
    background: opts.background === undefined ? 0x202020 : opts.background,
    antialias: opts.antialias ?? true,
    tfCacheS: opts.tfCacheS ?? null,
    onError: (e) => (opts.onError ?? console.error)(e),
    ...(opts.onToolEvent ? { onToolEvent: opts.onToolEvent } : {}),
    ...(opts.onFollowChange ? { onFollowChange: opts.onFollowChange } : {}),
    ...(opts.onContextMenu ? { onContextMenu: opts.onContextMenu } : {}),
  });
  await viewer.ready;
  return Object.assign(viewer, { fallbackReason: null, local: null }) as CreatedViewer;
}

async function createMain(opts: CreateViewerOptions, fallbackReason: string | null): Promise<CreatedViewer> {
  const canvas = opts.renderer ? null : canvasOf(opts);
  let closeConnection: (() => void) | null = null;
  let node = opts.node ?? null;
  if (!node && opts.url) {
    const conn = await connectNode(opts.url, opts.nodeName, (m) => console.warn(m), opts.domainId ?? 0);
    node = conn.node;
    closeConnection = conn.close;
  }
  const width = canvas?.clientWidth || canvas?.width || 1;
  const height = canvas?.clientHeight || canvas?.height || 1;
  let menu: ContextMenuHandle | null = null;
  const domMenu: ContextMenuHandler | undefined = canvas
    ? (request, select) => {
        menu?.close();
        menu = showContextMenu(canvas, request, (entryId) => {
          menu = null;
          select(entryId);
        });
      }
    : undefined;
  const onContextMenu = opts.onContextMenu ?? domMenu;
  const viewer = new Viewer({
    ...(canvas ? { canvas } : {}),
    ...(opts.renderer ? { renderer: opts.renderer } : {}),
    ...(opts.scene ? { scene: opts.scene } : {}),
    ...(opts.camera ? { camera: opts.camera } : {}),
    ...(opts.tf ? { tf: opts.tf } : {}),
    ...(opts.registry ? { registry: opts.registry } : {}),
    ...(opts.scheduler ? { scheduler: opts.scheduler } : {}),
    ...(opts.view ? { view: opts.view } : {}),
    ...(opts.fixedFrame ? { fixedFrame: opts.fixedFrame } : {}),
    ...(opts.tfCacheS !== undefined ? { tfCacheS: opts.tfCacheS } : {}),
    ...(opts.onError ? { onError: opts.onError } : {}),
    ...(opts.onToolEvent ? { onToolEvent: opts.onToolEvent } : {}),
    ...(opts.onFollowChange ? { onFollowChange: opts.onFollowChange } : {}),
    ...(opts.background !== undefined ? { background: opts.background } : {}),
    ...(opts.antialias !== undefined ? { antialias: opts.antialias } : {}),
    ...(onContextMenu ? { onContextMenu } : {}),
    ...(canvas ? { onCursor: (cursor: string) => (canvas.style.cursor = cursor) } : {}),
    node,
    width,
    height,
    pixelRatio: typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
  });
  if (closeConnection) viewer.onDispose(closeConnection);
  viewer.onDispose(() => menu?.close());
  if (canvas) {
    const binding = bindCanvas(
      canvas,
      (e) => viewer.input(e),
      (w, h, pr) => viewer.resize(w, h, pr),
    );
    viewer.onDispose(() => binding.detach());
  }
  return Object.assign(viewer, { fallbackReason, local: viewer }) as unknown as CreatedViewer;
}
