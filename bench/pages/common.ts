// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { StreamType } from "./cdr.js";

export interface PageStream {
  topic: string;
  type: StreamType;
}

export interface PageConfig {
  streams: PageStream[];
  /** "latency" keeps one row per message; "count" keeps counters only. */
  mode: "latency" | "count";
  /** Delay applied before each message is handled, in milliseconds. */
  delayMs: number;
  params: URLSearchParams;
}

export function parseConfig(): PageConfig {
  const params = new URLSearchParams(location.search);
  const streams = (params.get("streams") ?? "")
    .split(",")
    .filter((s) => s.length > 0)
    .map((s) => {
      const [topic, type] = s.split(":");
      return { topic: topic as string, type: type as StreamType };
    });
  return {
    streams,
    mode: params.get("mode") === "count" ? "count" : "latency",
    delayMs: Number(params.get("delay") ?? "0"),
    params,
  };
}

/** Wall-clock time in milliseconds since the epoch, from the page's monotonic clock. */
export function nowMs(): number {
  return performance.timeOrigin + performance.now();
}

export interface Rows {
  seq: number[];
  stampMs: number[];
  callbackMs: number[];
  decodedMs: number[];
  drawnMs: number[];
  /** Receive stages, present for pages that observe the link: first and last link message of the sample, and ready for delivery. */
  wireFirstMs?: number[];
  wireLastMs?: number[];
  reassembledMs?: number[];
}

/** Clock readings of the receive path of one sample, in milliseconds since the epoch. */
export interface WireTimes {
  first: number;
  last: number;
  reassembled: number;
}

/** What the page can resolve with its clock: the timer's granularity and the cost of reading it. */
export interface PageInfo {
  crossOriginIsolated: boolean;
  /** Smallest positive step of `performance.now()` in microseconds, over a burst of reads. */
  timerResolutionUs: number;
  /** Mean cost of one `performance.now()` read in nanoseconds. */
  clockReadNs: number;
}

export interface Dump {
  rows: Record<string, Rows>;
  counts: Record<string, number>;
  bytes: Record<string, number>;
  info?: PageInfo;
}

/** Measures the page clock: chromium clamps `performance.now()` to 100 us, or 5 us in a cross-origin isolated page. */
export function pageInfo(reads = 200000): PageInfo {
  let minStep = Infinity;
  let prev = performance.now();
  const t0 = performance.now();
  for (let i = 0; i < reads; i++) {
    const t = performance.now();
    const d = t - prev;
    if (d > 0 && d < minStep) minStep = d;
    prev = t;
  }
  const t1 = performance.now();
  return { crossOriginIsolated: self.crossOriginIsolated === true, timerResolutionUs: Number.isFinite(minStep) ? minStep * 1000 : 0, clockReadNs: ((t1 - t0) * 1e6) / reads };
}

export interface BenchApi {
  ready: boolean;
  error: string | null;
  counts(): Record<string, number>;
  dump(): Dump;
}

/** One protocol-coverage check: ok is null when the transport offers no way to try it. */
export interface ProbeCheck {
  ok: boolean | null;
  detail: string;
}

export interface ProbeApi {
  done: boolean;
  /** The page has declared its liveliness token (if it can) and waits for the harness to look for it. */
  tokenDeclared: boolean;
  /** The harness has looked; the page may go on. */
  peerChecked: boolean;
  /** The checks that need an idle link are done; the harness may start the publishers. */
  idleDone: boolean;
  results: Record<string, ProbeCheck>;
}

declare global {
  interface Window {
    __bench?: BenchApi;
    __probe?: ProbeApi;
  }
}

/** Collects protocol-coverage checks for the harness to read (window.__probe). */
export class Prober {
  private readonly api: ProbeApi = { done: false, tokenDeclared: false, peerChecked: false, idleDone: false, results: {} };

  constructor() {
    window.__probe = this.api;
  }

  set(name: string, ok: boolean | null, detail: string): void {
    this.api.results[name] = { ok, detail };
  }

  finish(): void {
    this.api.done = true;
  }

  idleFinished(): void {
    this.api.idleDone = true;
  }

  /** Announces the token and waits (bounded) until the harness has looked for it. */
  async tokenForPeer(timeoutMs = 20000): Promise<void> {
    this.api.tokenDeclared = true;
    const end = Date.now() + timeoutMs;
    while (!this.api.peerChecked && Date.now() < end) await sleep(100);
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Largest-payload and per-topic sample counters a probing page keeps. */
export class SampleTally {
  largest = 0;
  readonly counts: Record<string, number> = {};

  add(topic: string, bytes: number): void {
    this.counts[topic] = (this.counts[topic] ?? 0) + 1;
    if (bytes > this.largest) this.largest = bytes;
  }
}

export class Recorder {
  private readonly rows: Record<string, Rows> = {};
  private readonly countsByTopic: Record<string, number> = {};
  private readonly bytesByTopic: Record<string, number> = {};
  ready = false;
  error: string | null = null;

  constructor(private readonly mode: "latency" | "count") {}

  record(topic: string, byteLength: number, seq: number, stampMs: number, callbackMs: number, decodedMs: number, drawnMs: number, wire?: WireTimes): void {
    this.countsByTopic[topic] = (this.countsByTopic[topic] ?? 0) + 1;
    this.bytesByTopic[topic] = (this.bytesByTopic[topic] ?? 0) + byteLength;
    if (this.mode !== "latency") return;
    let r = this.rows[topic];
    if (!r) {
      r = { seq: [], stampMs: [], callbackMs: [], decodedMs: [], drawnMs: [] };
      this.rows[topic] = r;
    }
    r.seq.push(seq);
    r.stampMs.push(stampMs);
    r.callbackMs.push(callbackMs);
    r.decodedMs.push(decodedMs);
    r.drawnMs.push(drawnMs);
    if (wire) {
      (r.wireFirstMs ??= []).push(wire.first);
      (r.wireLastMs ??= []).push(wire.last);
      (r.reassembledMs ??= []).push(wire.reassembled);
    }
  }

  install(): void {
    const info = pageInfo();
    const self = {
      ready: () => this.ready,
      error: () => this.error,
    };
    window.__bench = {
      get ready() {
        return self.ready();
      },
      get error() {
        return self.error();
      },
      counts: () => ({ ...this.countsByTopic }),
      dump: () => ({ rows: this.rows, counts: { ...this.countsByTopic }, bytes: { ...this.bytesByTopic }, info }),
    };
  }
}
