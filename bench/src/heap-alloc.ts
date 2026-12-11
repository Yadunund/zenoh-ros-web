// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// JS heap bytes allocated per call, from the V8 sampling heap profiler (collected objects included;
// off-heap array buffers are not counted).

import type { Page } from "playwright";

interface HeapNode {
  selfSize: number;
  children: HeapNode[];
}

function totalSelfSize(n: HeapNode): number {
  return n.selfSize + n.children.reduce((a, c) => a + totalSelfSize(c), 0);
}

/**
 * Samples the heap while `run` loops `n` calls inside the page, after `warm` has run a few; returns
 * the bytes allocated per call, or null when the profiler is unavailable.
 */
export async function sampledAllocBytes(page: Page, warm: () => Promise<unknown>, run: () => Promise<unknown>, n: number): Promise<number | null> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await warm();
    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.startSampling", { samplingInterval: 4096, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    await run();
    const { profile } = (await cdp.send("HeapProfiler.stopSampling")) as unknown as { profile: { head: HeapNode } };
    return totalSelfSize(profile.head) / n;
  } catch {
    return null;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** Calls per sampling pass for a payload of `bytes`: enough for the sampler to see allocations, bounded in time. */
export function allocIterations(bytes: number): number {
  return Math.max(20, Math.min(3000, Math.floor(2e7 / Math.max(bytes, 1))));
}
