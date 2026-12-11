// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// A viewer with no ROS connection, drawing a grid and axes, for the smoke test (scripts/viz-smoke.ts).
// The harness reads `window.__smoke`.

import { createViewer, type CreatedViewer } from "../../src/viz/create.js";

interface Smoke {
  ready: boolean;
  error: string | null;
  viewer: CreatedViewer | null;
}

declare global {
  interface Window {
    __smoke?: Smoke;
  }
}

const params = new URLSearchParams(location.search);
const smoke: Smoke = { ready: false, error: null, viewer: null };
window.__smoke = smoke;

async function main(): Promise<void> {
  const canvas = document.getElementById("c") as HTMLCanvasElement;
  const mode = params.get("mode") === "worker" ? "worker" : "main";
  const viewer = await createViewer({
    canvas,
    mode,
    fixedFrame: "map",
    view: { distance: 8, yaw: 0.6, pitch: 0.7 },
    ...(mode === "worker" ? { worker: () => new Worker(new URL("./viz-worker.ts", import.meta.url), { type: "module" }) } : {}),
    onError: (e) => {
      smoke.error = String(e);
    },
  });
  smoke.viewer = viewer;
  viewer.addDisplay("grid", { cells: 10, cellSize: 1, color: 0xffffff });
  viewer.addDisplay("axes", { length: 2 });
  await viewer.renderNow();
  smoke.ready = true;
}

main().catch((e: unknown) => {
  smoke.error = String(e);
});
