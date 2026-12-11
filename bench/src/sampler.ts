// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Samples resident set and CPU of every process involved once a second, grouped by role, plus the
// page's JS heap.

import { CLOCK_TICKS_PER_SECOND, descendants, readProc, sleep } from "./proc.js";
import { summarizeSeries, type SeriesSummary } from "./stats.js";

export interface Target {
  group: string;
  pid: number;
  /** Also sample every descendant of pid, under the same group. */
  tree?: boolean;
}

/** Classifies a Chromium process from its command line. */
export function chromiumGroup(cmdline: string): string {
  const m = /--type=([a-z-]+)/.exec(cmdline);
  if (!m) return "chromium-browser";
  if (m[1] === "gpu-process") return "chromium-gpu";
  if (m[1] === "renderer") return "chromium-renderer";
  return "chromium-other";
}

export interface Series {
  tMs: number[];
  values: number[];
}

export interface SampleSet {
  rssMb: Record<string, Series>;
  cpuPercent: Record<string, Series>;
  jsHeapMb: Series;
}

export interface SamplerOptions {
  targets: () => Target[];
  chromiumPid: () => number | null;
  jsHeapBytes: () => Promise<number | null>;
  intervalMs?: number;
}

export class Sampler {
  private running = false;
  private loop: Promise<void> | null = null;
  readonly data: SampleSet = { rssMb: {}, cpuPercent: {}, jsHeapMb: { tMs: [], values: [] } };
  private prevTicks = new Map<number, number>();
  private prevT = 0;

  constructor(private readonly opts: SamplerOptions) {}

  start(): void {
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<SampleSet> {
    this.running = false;
    await this.loop;
    return this.data;
  }

  private push(map: Record<string, Series>, group: string, t: number, v: number): void {
    const s = (map[group] ??= { tMs: [], values: [] });
    s.tMs.push(t);
    s.values.push(v);
  }

  private async run(): Promise<void> {
    const interval = this.opts.intervalMs ?? 1000;
    let next = Date.now();
    while (this.running) {
      await this.sampleOnce();
      next += interval;
      await sleep(Math.max(0, next - Date.now()));
    }
  }

  private async sampleOnce(): Promise<void> {
    const t = Date.now();
    const entries: { group: string; pid: number }[] = [];
    for (const t of this.opts.targets()) {
      entries.push({ group: t.group, pid: t.pid });
      if (t.tree) for (const pid of descendants(t.pid)) entries.push({ group: t.group, pid });
    }
    const root = this.opts.chromiumPid();
    if (root !== null) {
      for (const pid of [root, ...descendants(root)]) {
        const info = readProc(pid);
        if (info) entries.push({ group: chromiumGroup(info.cmdline), pid });
      }
    }
    const rss = new Map<string, number>();
    const cpu = new Map<string, number>();
    const dt = this.prevT ? (t - this.prevT) / 1000 : 0;
    const ticksNow = new Map<number, number>();
    for (const e of entries) {
      const info = readProc(e.pid);
      if (!info) continue;
      rss.set(e.group, (rss.get(e.group) ?? 0) + info.rssKb / 1024);
      ticksNow.set(e.pid, info.cpuTicks);
      const prev = this.prevTicks.get(e.pid);
      if (prev !== undefined && dt > 0) {
        cpu.set(e.group, (cpu.get(e.group) ?? 0) + ((info.cpuTicks - prev) / CLOCK_TICKS_PER_SECOND / dt) * 100);
      } else if (!cpu.has(e.group)) {
        cpu.set(e.group, 0);
      }
    }
    this.prevTicks = ticksNow;
    this.prevT = t;
    for (const [g, v] of rss) this.push(this.data.rssMb, g, t, v);
    if (dt > 0) for (const [g, v] of cpu) this.push(this.data.cpuPercent, g, t, v);
    const heap = await this.opts.jsHeapBytes().catch(() => null);
    if (heap !== null) {
      this.data.jsHeapMb.tMs.push(t);
      this.data.jsHeapMb.values.push(heap / (1024 * 1024));
    }
  }
}

export interface SeriesSummaries {
  rssMb: Record<string, SeriesSummary>;
  cpuPercent: Record<string, SeriesSummary>;
  jsHeapMb: SeriesSummary;
}

/** Summarises the samples that fall inside [fromMs, toMs]. */
export function summarizeSamples(data: SampleSet, fromMs: number, toMs: number): SeriesSummaries {
  const one = (s: Series): SeriesSummary => {
    const t: number[] = [];
    const v: number[] = [];
    s.tMs.forEach((tm, i) => {
      if (tm >= fromMs && tm <= toMs) {
        t.push((tm - fromMs) / 1000);
        v.push(s.values[i] as number);
      }
    });
    return summarizeSeries(t, v);
  };
  const many = (m: Record<string, Series>): Record<string, SeriesSummary> =>
    Object.fromEntries(Object.entries(m).map(([k, s]) => [k, one(s)]));
  return { rssMb: many(data.rssMb), cpuPercent: many(data.cpuPercent), jsHeapMb: one(data.jsHeapMb) };
}
