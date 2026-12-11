// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The Worker of the `stress` transport page in Worker mode.

import { startTransport, type TransportCounts } from "./stress-transport-core.js";

let counts: (() => TransportCounts) | null = null;
self.onmessage = (e: MessageEvent<{ type: string; req?: number; ws?: string; topic?: string; msgType?: string; decode?: boolean }>) => {
  const m = e.data;
  if (m.type === "start") {
    startTransport(m.ws as string, m.topic as string, m.msgType as string, m.decode !== false)
      .then((c) => {
        counts = c;
        self.postMessage({ type: "ready" });
      })
      .catch((err: unknown) => self.postMessage({ type: "error", error: String(err) }));
  } else if (m.type === "counts") self.postMessage({ type: "counts", req: m.req, counts: counts ? counts() : null });
};
