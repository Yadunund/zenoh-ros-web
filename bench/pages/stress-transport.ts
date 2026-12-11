// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The `stress` scenario's transport page: `mode=main` subscribes on the page's main thread,
// `mode=worker` in a module Worker (stress-transport-worker.ts), which the page asks for counts.

import { startTransport, type TransportCounts } from "./stress-transport-core.js";

declare global {
  interface Window {
    __stress?: { ready: boolean; error: string | null; counts(): Promise<TransportCounts | null> };
  }
}

const params = new URLSearchParams(location.search);
const api: NonNullable<Window["__stress"]> = { ready: false, error: null, counts: async () => null };
window.__stress = api;
const ws = params.get("ws") ?? "";
const topic = params.get("topic") ?? "/stress/bytes";
const type = params.get("type") ?? "std_msgs/msg/UInt8MultiArray";
const decode = params.get("decode") !== "0";

async function main(): Promise<void> {
  if (params.get("mode") === "worker") {
    const w = new Worker(new URL("./stress-transport-worker.ts", import.meta.url), { type: "module" });
    let next = 0;
    const waiting = new Map<number, (c: TransportCounts | null) => void>();
    w.onmessage = (e: MessageEvent<{ type: string; req?: number; counts?: TransportCounts; error?: string }>) => {
      if (e.data.type === "ready") api.ready = true;
      else if (e.data.type === "error") api.error = e.data.error ?? "error";
      else if (e.data.type === "counts") waiting.get(e.data.req as number)?.(e.data.counts ?? null);
    };
    api.counts = () =>
      new Promise((resolve) => {
        const req = ++next;
        waiting.set(req, resolve);
        w.postMessage({ type: "counts", req });
      });
    w.postMessage({ type: "start", ws, topic, msgType: type, decode });
    return;
  }
  const counts = await startTransport(ws, topic, type, decode);
  api.counts = async () => counts();
  api.ready = true;
}

main().catch((e: unknown) => {
  api.error = String(e);
});
