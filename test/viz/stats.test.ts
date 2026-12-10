// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { MessageStats, now } from "../../src/viz/stats.js";

const info = (sequence: bigint, sourceMs: number, receivedAtMs: number) => ({ sequence, sourceTimestampNs: BigInt(sourceMs) * 1_000_000n, receivedAtMs }) as never;

test("work that completes after the handler returns is timed from when the message arrived", () => {
  const s = new MessageStats();
  const started = now() - 25;
  s.endAt(info(5n, 1000, 1004), started);
  s.begin();
  s.end(info(7n, 1100, 1103));
  const snap = s.snapshot();
  expect(snap.messages).toBe(2);
  expect([snap.firstSequence, snap.lastSequence]).toEqual([5, 7]);
  expect(snap.workMaxMs).toBeGreaterThanOrEqual(25);
  expect(snap.lagSumMs).toBeCloseTo(7, 9);
});
