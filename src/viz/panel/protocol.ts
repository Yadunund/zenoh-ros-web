// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Messages between the main thread and the Worker that runs an image panel: plain data; the canvas
// moves to the Worker without a copy.

import type { ImagePanelOptions, PanelStats } from "./image-panel.js";

export type ToPanelWorker =
  | { type: "init"; canvas: OffscreenCanvas; width: number; height: number; pixelRatio: number; url: string; nodeName: string; domainId: number; options: ImagePanelOptions }
  | { type: "resize"; width: number; height: number; pixelRatio: number }
  | { type: "setTopic"; topic: string | null }
  | { type: "setOptions"; options: Record<string, unknown> }
  | { type: "stats"; req: number }
  | { type: "dispose" };

export type FromPanelWorker =
  | { type: "ready" }
  | { type: "error"; name: string; message: string }
  | { type: "stats"; req: number; stats: PanelStats }
  | { type: "disposed" };
