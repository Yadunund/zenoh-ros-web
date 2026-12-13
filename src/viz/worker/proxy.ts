// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { mapPalette } from "../builtin/map.js";
import { checkLut, resolveColormap } from "../colormap.js";
import { DEFAULT_VIEW, type FollowTarget, type ViewOptions, type ViewState } from "../controls.js";
import type { DisplayHandle } from "../display.js";
import { bindCanvas, type CanvasBinding } from "../input.js";
import { showContextMenu, type ContextMenuHandle, type ContextMenuHandler } from "../menu.js";
import type { Transform } from "../tf/index.js";
import type { ToolEvent, ToolOptions } from "../tools.js";
import type { ViewerApi, ViewerStats } from "../viewer.js";
import type { FromWorker, ToWorker } from "./protocol.js";

export interface WorkerViewerOptions {
  canvas: HTMLCanvasElement;
  worker: Worker;
  url: string | null;
  nodeName: string;
  domainId: number;
  fixedFrame: string;
  view: ViewOptions;
  background: number | null;
  antialias: boolean;
  tfCacheS: number | null;
  onError: (error: Error) => void;
  onToolEvent?: (event: ToolEvent) => void;
  onFollowChange?: (follow: FollowTarget | null) => void;
  onContextMenu?: ContextMenuHandler;
}

/**
 * Display options in a form that crosses to a Worker. A `scheme` given as a function is evaluated here into its 256-entry table
 * (a function cannot be cloned), a `scheme` or `colormap` table given as numbers becomes a `Uint8Array`, and every colormap or
 * palette is checked, so a malformed one throws at the call and not as an error from the Worker. Other options are passed as
 * they are.
 */
export function serializableOptions(options: Record<string, unknown>): Record<string, unknown> {
  const out = { ...options };
  const scheme = out["scheme"];
  if (scheme !== undefined && scheme !== null) {
    if (typeof scheme === "function" || (typeof scheme === "object" && "lut" in scheme)) out["scheme"] = { lut: mapPalette(scheme as never) };
    else mapPalette(scheme as never);
  }
  const colormap = out["colormap"];
  if (colormap !== undefined && colormap !== null) {
    if (typeof colormap === "object" && "lut" in colormap) out["colormap"] = { lut: checkLut((colormap as { lut: Uint8Array | number[] }).lut).slice() };
    else resolveColormap(colormap as never);
  }
  return out;
}

/**
 * The viewer as seen from the main thread in Worker mode. The canvas is transferred to the
 * Worker, which owns transport, ROS, decoding, TF and rendering; this side forwards pointer,
 * double-click, wheel and key events and size changes and mirrors the view. Requests that need an answer
 * (`lookupTransform`, `getStats`, `renderNow`) are promises.
 */
export class WorkerViewer implements ViewerApi {
  readonly mode = "worker" as const;
  private readonly worker: Worker;
  private readonly binding: CanvasBinding;
  private view: ViewState = { ...DEFAULT_VIEW, target: { ...DEFAULT_VIEW.target } };
  private fixed: string;
  private nextId = 1;
  private nextReq = 1;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private disposed = false;
  private resolveReady!: () => void;
  private rejectReady!: (e: Error) => void;
  private disposeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly canvas: HTMLCanvasElement;
  private menu: ContextMenuHandle | null = null;
  /** Resolves when the Worker has created its renderer and, if a URL was given, connected. */
  readonly ready = new Promise<void>((resolve, reject) => {
    this.resolveReady = resolve;
    this.rejectReady = reject;
  });

  constructor(private readonly opts: WorkerViewerOptions) {
    this.worker = opts.worker;
    this.fixed = opts.fixedFrame;
    this.view = { ...this.view, ...opts.view, target: { ...this.view.target, ...opts.view.target } } as ViewState;
    const canvas = opts.canvas;
    this.canvas = canvas;
    const offscreen = canvas.transferControlToOffscreen();
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.receive(e.data);
    this.worker.onerror = (e) => {
      const err = new Error(e.message || "the viewer Worker failed");
      this.rejectReady(err);
      opts.onError(err);
    };
    const dpr = window.devicePixelRatio || 1;
    const width = canvas.clientWidth || canvas.width;
    const height = canvas.clientHeight || canvas.height;
    this.send(
      {
        type: "init",
        canvas: offscreen,
        width,
        height,
        pixelRatio: dpr,
        url: opts.url,
        nodeName: opts.nodeName,
        domainId: opts.domainId,
        fixedFrame: opts.fixedFrame,
        view: opts.view,
        background: opts.background,
        antialias: opts.antialias,
        tfCacheS: opts.tfCacheS,
      },
      [offscreen],
    );
    this.binding = bindCanvas(
      canvas,
      (event) => this.send({ type: "input", event }),
      (w, h, pr) => this.resize(w, h, pr),
    );
  }

  get fixedFrame(): string {
    return this.fixed;
  }

  addDisplay(type: string, options: Record<string, unknown> = {}, transfer: Transferable[] = []): DisplayHandle {
    const id = this.nextId++;
    this.send({ type: "addDisplay", id, displayType: type, options: serializableOptions(options) }, transfer);
    let removed = false;
    return {
      id,
      type,
      setTopic: (topic) => this.send({ type: "display", id, op: "setTopic", arg: topic }),
      setFrame: (frame) => this.send({ type: "display", id, op: "setFrame", arg: frame }),
      setOptions: (o, t = []) => this.send({ type: "display", id, op: "setOptions", arg: serializableOptions(o) }, t),
      remove: () => {
        if (removed) return;
        removed = true;
        this.send({ type: "display", id, op: "remove", arg: null });
      },
    };
  }

  setFixedFrame(frame: string): void {
    this.fixed = frame;
    this.send({ type: "setFixedFrame", frame });
  }

  setView(view: ViewOptions): void {
    this.view = { ...this.view, ...view, target: { ...this.view.target, ...view.target } } as ViewState;
    this.send({ type: "setView", view });
  }

  setTool(tool: ToolOptions | null): void {
    this.send({ type: "setTool", tool });
  }

  selectMenuEntry(menuId: number, entryId: number | null): void {
    this.send({ type: "menuSelect", menuId, entryId });
  }

  /** The view as the Worker last reported it (it follows input and the followed frame). */
  getView(): ViewState {
    return { ...this.view, target: { ...this.view.target } };
  }

  resize(width: number, height: number, pixelRatio = window.devicePixelRatio || 1): void {
    this.send({ type: "resize", width, height, pixelRatio });
  }

  /** The Worker renders on demand by itself; this marks its scene dirty. */
  requestRender(): void {
    this.send({ type: "requestRender" });
  }

  renderNow(): Promise<void> {
    return this.request("render", []).then(() => undefined);
  }

  lookupTransform(target: string, source: string, time = 0): Promise<Transform> {
    return this.request("lookup", [target, source, time]) as Promise<Transform>;
  }

  getStats(): Promise<ViewerStats> {
    return this.request("stats", []) as Promise<ViewerStats>;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.menu?.close();
    this.binding.detach();
    for (const p of this.pending.values()) p.reject(new Error("the viewer was disposed"));
    this.pending.clear();
    this.worker.postMessage({ type: "dispose" } satisfies ToWorker);
    // The Worker closes the connection, then reports; a Worker that does not answer is terminated.
    this.disposeTimer = setTimeout(() => this.worker.terminate(), 2000);
  }

  private send(message: ToWorker, transfer: Transferable[] = []): void {
    if (this.disposed) return;
    this.worker.postMessage(message, transfer);
  }

  private request(op: "lookup" | "stats" | "render", args: unknown[]): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error("the viewer was disposed"));
    const req = this.nextReq++;
    return new Promise((resolve, reject) => {
      this.pending.set(req, { resolve, reject });
      this.worker.postMessage({ type: "request", req, op, args } satisfies ToWorker);
    });
  }

  private receive(m: FromWorker): void {
    switch (m.type) {
      case "ready":
        this.resolveReady();
        break;
      case "error": {
        const err = new Error(m.message);
        err.name = m.name;
        this.rejectReady(err);
        this.opts.onError(err);
        break;
      }
      case "view":
        this.view = m.view;
        break;
      case "follow":
        this.view = { ...this.view, follow: m.follow };
        this.opts.onFollowChange?.(m.follow);
        break;
      case "tool":
        this.opts.onToolEvent?.(m.event);
        break;
      case "menu": {
        const select = (entryId: number | null): void => this.selectMenuEntry(m.request.menuId, entryId);
        if (this.opts.onContextMenu) this.opts.onContextMenu(m.request, select);
        else {
          this.menu?.close();
          this.menu = showContextMenu(this.canvas, m.request, (entryId) => {
            this.menu = null;
            select(entryId);
          });
        }
        break;
      }
      case "cursor":
        this.canvas.style.cursor = m.cursor;
        break;
      case "response": {
        const p = this.pending.get(m.req);
        if (!p) break;
        this.pending.delete(m.req);
        if (m.ok) p.resolve(m.value);
        else {
          const err = new Error(m.error.message);
          err.name = m.error.name;
          p.reject(err);
        }
        break;
      }
      case "disposed":
        if (this.disposeTimer) clearTimeout(this.disposeTimer);
        this.worker.terminate();
        break;
    }
  }
}
