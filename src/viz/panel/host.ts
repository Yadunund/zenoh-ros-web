// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Worker side of a panel in Worker mode: the connection, the subscription, decoding and drawing
// run here, on an OffscreenCanvas.

import { connectNode } from "../viewer.js";
import { ImagePanel } from "./image-panel.js";
import type { FromPanelWorker, ToPanelWorker } from "./protocol.js";

export interface PanelWorkerScope {
  postMessage(message: FromPanelWorker): void;
  onmessage: ((event: { data: ToPanelWorker }) => void) | null;
  close?(): void;
}

/** Serves one image panel in this Worker. */
export function servePanel(scope: PanelWorkerScope = self as unknown as PanelWorkerScope): void {
  let panel: ImagePanel | null = null;
  let closeConnection: (() => void) | null = null;
  const queue: ToPanelWorker[] = [];
  let initializing = false;
  const fail = (e: unknown): void => {
    const err = e instanceof Error ? e : new Error(String(e));
    scope.postMessage({ type: "error", name: err.name, message: err.message });
  };
  const handle = (msg: ToPanelWorker): void => {
    const p = panel;
    if (!p) return;
    switch (msg.type) {
      case "resize":
        p.resize(msg.width, msg.height, msg.pixelRatio);
        break;
      case "setTopic":
        p.setTopic(msg.topic);
        break;
      case "setOptions":
        p.setOptions(msg.options);
        break;
      case "stats":
        scope.postMessage({ type: "stats", req: msg.req, stats: { ...p.stats(), mode: "worker", heapBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null } });
        break;
      case "dispose":
        p.dispose();
        closeConnection?.();
        panel = null;
        scope.postMessage({ type: "disposed" });
        scope.close?.();
        break;
      default:
        break;
    }
  };
  scope.onmessage = (event) => {
    const msg = event.data;
    if (msg.type === "init") {
      initializing = true;
      void (async () => {
        try {
          const conn = await connectNode(msg.url, msg.nodeName, (m) => console.warn(m), msg.domainId);
          closeConnection = conn.close;
          panel = new ImagePanel(msg.canvas, msg.options, { node: conn.node, onError: fail });
          panel.resize(msg.width, msg.height, msg.pixelRatio);
          scope.postMessage({ type: "ready" });
          for (const m of queue.splice(0)) handle(m);
        } catch (e) {
          fail(e);
        } finally {
          initializing = false;
        }
      })();
    } else if (!panel) {
      if (initializing) queue.push(msg);
    } else handle(msg);
  };
}
