// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Turns a Chromium trace with the `disabled-by-default-v8.cpu_profiler` category into per-thread
// CPU attribution: the sampled time of each thread (main thread and Workers alike), and the self
// and total time of its hottest functions.

export interface FunctionTime {
  name: string;
  selfMs: number;
  totalMs: number;
}

export interface ThreadProfile {
  pid: number;
  tid: number;
  thread: string;
  sampledMs: number;
  /** Sampled time outside `(idle)`. */
  busyMs: number;
  top: FunctionTime[];
}

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  id?: string;
  ts?: number;
  args?: {
    name?: string;
    data?: {
      startTime?: number;
      cpuProfile?: { nodes?: { id: number; parent?: number; callFrame: { functionName: string; url?: string; lineNumber?: number } }[]; samples?: number[] };
      timeDeltas?: number[];
    };
  };
}

interface Profile {
  pid: number;
  tid: number;
  nodes: Map<number, { name: string; parent: number | undefined }>;
  samples: number[];
  deltas: number[];
}

function label(cf: { functionName: string; url?: string; lineNumber?: number }): string {
  const fn = cf.functionName || "(anonymous)";
  if (!cf.url) return fn;
  const file = cf.url.split("/").pop()?.split("?")[0] ?? "";
  return `${fn} ${file}:${(cf.lineNumber ?? 0) + 1}`;
}

export function summarizeTrace(events: readonly TraceEvent[], topN = 25): ThreadProfile[] {
  const threadNames = new Map<string, string>();
  for (const e of events) if (e.ph === "M" && e.name === "thread_name" && e.args?.name) threadNames.set(`${e.pid}:${e.tid}`, e.args.name);
  const profiles = new Map<string, Profile>();
  for (const e of events) {
    if (e.name === "Profile" && e.id !== undefined) profiles.set(`${e.pid}:${e.id}`, { pid: e.pid, tid: e.tid, nodes: new Map(), samples: [], deltas: [] });
  }
  for (const e of events) {
    if (e.name !== "ProfileChunk" || e.id === undefined) continue;
    const p = profiles.get(`${e.pid}:${e.id}`);
    const d = e.args?.data;
    if (!p || !d) continue;
    for (const n of d.cpuProfile?.nodes ?? []) p.nodes.set(n.id, { name: label(n.callFrame), parent: n.parent });
    for (const s of d.cpuProfile?.samples ?? []) p.samples.push(s);
    for (const t of d.timeDeltas ?? []) p.deltas.push(t);
  }
  const out: ThreadProfile[] = [];
  for (const p of profiles.values()) {
    const self = new Map<string, number>();
    const total = new Map<string, number>();
    let sampled = 0;
    let idle = 0;
    // A sample's weight is the delta to the next sample.
    for (let i = 0; i < p.samples.length; i++) {
      const w = (i + 1 < p.deltas.length ? (p.deltas[i + 1] as number) : 0) / 1000;
      if (w <= 0 || w > 100) continue;
      sampled += w;
      const leaf = p.nodes.get(p.samples[i] as number);
      if (!leaf) continue;
      if (leaf.name === "(idle)") {
        idle += w;
        continue;
      }
      self.set(leaf.name, (self.get(leaf.name) ?? 0) + w);
      const seen = new Set<string>();
      for (let id: number | undefined = p.samples[i]; id !== undefined; ) {
        const n = p.nodes.get(id);
        if (!n) break;
        if (!seen.has(n.name)) {
          seen.add(n.name);
          total.set(n.name, (total.get(n.name) ?? 0) + w);
        }
        id = n.parent;
      }
    }
    const top = [...self.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([name, selfMs]) => ({ name, selfMs, totalMs: total.get(name) ?? selfMs }));
    const hotTotals = [...total.entries()]
      .filter(([n]) => n !== "(root)" && n !== "(program)")
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([name, totalMs]) => ({ name, selfMs: self.get(name) ?? 0, totalMs }));
    for (const h of hotTotals) if (!top.some((t) => t.name === h.name)) top.push(h);
    out.push({ pid: p.pid, tid: p.tid, thread: threadNames.get(`${p.pid}:${p.tid}`) ?? "?", sampledMs: sampled, busyMs: sampled - idle, top });
  }
  return out.filter((t) => t.busyMs > 1).sort((a, b) => b.busyMs - a.busyMs);
}
