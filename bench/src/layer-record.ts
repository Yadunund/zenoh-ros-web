// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Record of the layer-overhead scenario. It shares the JSONL directory and the report of the other
// scenarios and is told apart by `kind`.

import type { BundleSize } from "./bundle.js";
import type { MachineInfo } from "./machine.js";
import type { FixedCosts, LayerName } from "../pages/layer-overhead.js";
import type { PageInfo } from "../pages/common.js";

export interface LayerRow {
  id: string;
  layer: LayerName;
  op: string;
  payload: string;
  /** Size of the CDR payload the case moves. */
  bytes: number;
  batch: number;
  batches: number;
  nsP50: number;
  nsP99: number;
  nsMean: number;
  /** JS heap bytes allocated per message (V8 sampling heap profiler; off-heap array buffers are not counted). */
  allocBytesPerMsg: number | null;
  /** Facts about the replayed message the timing depends on. */
  detail: Record<string, number | string | boolean>;
  error: string | null;
}

export interface LayerRecord {
  schema: 1;
  kind: "layer";
  scenario: "layer-overhead";
  /** Shared by the records of one invocation. */
  runId: string;
  startedAt: string;
  budgetMs: number;
  rows: LayerRow[];
  fixed: FixedCosts;
  /** Minified ES modules (raw and gzip bytes) by layer. */
  bundles: Record<string, BundleSize>;
  page: PageInfo;
  machine: MachineInfo;
  browser: { version: string };
  library: { commit: string; dirty: boolean };
  load: { before: number[]; after: number[] };
  warnings: string[];
}

export function isLayerRecord(r: unknown): r is LayerRecord {
  return typeof r === "object" && r !== null && (r as { kind?: unknown }).kind === "layer";
}
