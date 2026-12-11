// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The interface every comparison arm implements. An arm starts whatever serves the data to a
// browser page (routers, bridges, viewer servers), and tells the runner which page to open and how
// latency is observed. The runner owns the publisher, the browser, the sampler and the records.

import type { Page } from "playwright";
import type { ProcessSet } from "./proc.js";
import type { Stage, StreamSpec } from "./record.js";
import type { Target } from "./sampler.js";

export interface ArmVariant {
  name: string;
  /** Delay inserted before each message is handled, in milliseconds (the canary). */
  delayMs: number;
  /** Bridge parameters set for this variant (arms that run a bridge). */
  bridgeParams?: Record<string, number | string>;
}

export interface ArmStartContext {
  runDir: string;
  processes: ProcessSet;
  /** Origin of the server that serves the harness pages (bench/pages). */
  pagesOrigin: string;
  streams: StreamSpec[];
  /** "latency" keeps one row per message in the page; "count" keeps counters only. */
  mode: "latency" | "count";
  /** True when the run measures what is on screen; viewers then use an image-only layout. */
  paint: boolean;
  variant: ArmVariant | null;
  /** True when the run puts heavy synthetic work on the page's main thread (`ui-contention`); arms that cannot do it refuse. */
  contention?: boolean;
  /** A scene the scene publisher publishes (`nav2`) instead of the benchmark's streams; arms that cannot show it refuse. */
  scene?: string;
  /** A scene the scene publisher publishes next to the benchmark streams (`nav2`), as load behind the measurement; arms that cannot show it refuse. */
  backgroundScene?: string;
}

export interface ArmSession {
  /** Environment for the ROS publisher so it joins this arm's router. */
  rosEnv: Record<string, string>;
  pageUrl: string;
  /**
   * True when the page exposes window.__bench (see bench/pages/common.ts) and so reports in-page
   * stages. False for viewers that cannot be instrumented; they are measured from the screen.
   */
  instrumented: boolean;
  /** The in-page stages this arm reports. */
  stages: Stage[];
  /** Extra processes to sample, beyond those the arm spawned through ProcessSet. */
  targets: Target[];
  /** Parameters worth recording with the result (ports excluded). */
  parameters: Record<string, unknown>;
  /** Seconds to discard at the start of a run while the arm settles. */
  warmupS: number;
  /** Extra readiness wait after the page has loaded, for arms that cannot signal it. */
  waitReady?(page: Page): Promise<void>;
  /** The JS heap in use outside the page's own isolate (a Worker's), bytes; added to the page's heap in the records. */
  extraHeapBytes?(page: Page): Promise<number | null>;
  /** Called at the end of the measurement window; what it returns is recorded with the arm's parameters. */
  collect?(page: Page): Promise<Record<string, unknown>>;
}

export interface Arm {
  name: string;
  description: string;
  /** Which scenarios the arm can take part in. */
  supports: { transportLatency: boolean; paintLatency: boolean; memorySoak: boolean; uiContention?: boolean };
  variants?: ArmVariant[];
  start(ctx: ArmStartContext): Promise<ArmSession>;
}
