// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Worker side of Worker mode: transport, ROS, decoding, TF and rendering run here, on an
// OffscreenCanvas; the main thread only forwards input and resizes. A Worker entry module calls
// `serveViewer`, optionally registering its own displays and converters first.

import { createDefaultRegistry } from "../builtin/index.js";
import type { DisplayHandle } from "../display.js";
import type { DisplayRegistry } from "../registry.js";
import { connectNode, Viewer } from "../viewer.js";
import type { FromWorker, ToWorker } from "./protocol.js";

/** The slice of a dedicated Worker's global scope that the host uses. */
export interface WorkerScope {
  /** Sends a message to the main thread. */
  postMessage(message: FromWorker): void;
  /** Receives the messages of the main thread. */
  onmessage: ((event: { data: ToWorker }) => void) | null;
  /** Closes the Worker, when the scope can. */
  close?(): void;
}

/**
 * Serves one viewer in this Worker. `setup` receives the registry before the viewer exists, so
 * the entry module can register displays and converters that `addDisplay` then creates by name.
 */
export function serveViewer(setup?: (registry: DisplayRegistry) => void, scope: WorkerScope = self as unknown as WorkerScope): void {
  const registry = createDefaultRegistry();
  setup?.(registry);
  const handles = new Map<number, DisplayHandle>();
  const queue: ToWorker[] = [];
  let viewer: Viewer | null = null;
  let closeConnection: (() => void) | null = null;
  let initializing = false;
  let lastViewSent = "";

  const post = (m: FromWorker): void => scope.postMessage(m);
  const fail = (e: unknown, displayId: number | null = null): void => {
    const err = e instanceof Error ? e : new Error(String(e));
    post({ type: "error", name: err.name, message: err.message, displayId });
  };

  const handle = (msg: ToWorker): void => {
    const v = viewer;
    if (!v) return;
    switch (msg.type) {
      case "resize":
        v.resize(msg.width, msg.height, msg.pixelRatio);
        break;
      case "input":
        v.input(msg.event);
        break;
      case "addDisplay":
        try {
          handles.set(msg.id, v.addDisplay(msg.displayType, msg.options));
        } catch (e) {
          fail(e, msg.id);
        }
        break;
      case "display": {
        const h = handles.get(msg.id);
        if (!h) break;
        if (msg.op === "remove") {
          h.remove();
          handles.delete(msg.id);
        } else if (msg.op === "setTopic") h.setTopic(msg.arg as string | null);
        else if (msg.op === "setFrame") h.setFrame(msg.arg as string | null);
        else h.setOptions(msg.arg as Record<string, unknown>);
        break;
      }
      case "setFixedFrame":
        v.setFixedFrame(msg.frame);
        break;
      case "setView":
        v.setView(msg.view);
        break;
      case "setTool":
        v.setTool(msg.tool);
        break;
      case "menuSelect":
        v.selectMenuEntry(msg.menuId, msg.entryId);
        break;
      case "requestRender":
        v.requestRender();
        break;
      case "request":
        void respond(v, msg);
        break;
      case "dispose":
        v.dispose();
        closeConnection?.();
        viewer = null;
        post({ type: "disposed" });
        scope.close?.();
        break;
      default:
        break;
    }
  };

  const respond = async (v: Viewer, msg: Extract<ToWorker, { type: "request" }>): Promise<void> => {
    try {
      let value: unknown;
      if (msg.op === "lookup") value = await v.lookupTransform(msg.args[0] as string, msg.args[1] as string, msg.args[2] as number | undefined);
      else if (msg.op === "stats") value = { ...(await v.getStats()), mode: "worker", heapBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null };
      else {
        await v.renderNow();
        value = null;
      }
      post({ type: "response", req: msg.req, ok: true, value });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      post({ type: "response", req: msg.req, ok: false, error: { name: err.name, message: err.message } });
    }
  };

  const init = async (msg: Extract<ToWorker, { type: "init" }>): Promise<void> => {
    initializing = true;
    try {
      let node = null;
      if (msg.url) {
        const conn = await connectNode(msg.url, msg.nodeName, (m) => console.warn(m), msg.domainId);
        node = conn.node;
        closeConnection = conn.close;
      }
      viewer = new Viewer({
        canvas: msg.canvas,
        node,
        registry,
        fixedFrame: msg.fixedFrame,
        view: msg.view,
        background: msg.background,
        antialias: msg.antialias,
        width: msg.width,
        height: msg.height,
        pixelRatio: msg.pixelRatio,
        ...(msg.tfCacheS !== null ? { tfCacheS: msg.tfCacheS } : {}),
        onToolEvent: (event) => post({ type: "tool", event }),
        onContextMenu: (request) => post({ type: "menu", request }),
        onCursor: (cursor) => post({ type: "cursor", cursor }),
        onFollowChange: (follow) => post({ type: "follow", follow }),
        onError: (e, d) => fail(d ? new Error(`${d.type}: ${e instanceof Error ? e.message : String(e)}`) : e),
        onRender: () => {
          const view = viewer?.controls?.getView();
          if (!view) return;
          const key = JSON.stringify(view);
          if (key !== lastViewSent) {
            lastViewSent = key;
            post({ type: "view", view });
          }
        },
      });
      post({ type: "ready" });
      for (const m of queue.splice(0)) handle(m);
    } catch (e) {
      fail(e);
    } finally {
      initializing = false;
    }
  };

  scope.onmessage = (event) => {
    const msg = event.data;
    if (msg.type === "init") {
      void init(msg);
    } else if (!viewer) {
      if (initializing) queue.push(msg);
    } else {
      handle(msg);
    }
  };
}
