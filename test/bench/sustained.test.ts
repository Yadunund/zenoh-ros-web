// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { SCENARIOS } from "../../bench/src/scenarios.js";
import { MAX_LAG_SLOPE_MS_PER_S, NAV2_DISPLAYS, resultOf, slope, SUSTAINED_DISPLAYS, SUSTAINED_RATES, sustainedTable, type Reading, type SustainedRecord } from "../../bench/src/sustained.js";

const stats = (messages: number, lastSequence: number, lag: number, lagSum = lag * messages) => ({ messages, conflated: 0, firstSequence: 1, lastSequence, lagSumMs: lagSum, lagMaxMs: lag, lastLagMs: lag, workSumMs: messages * 0.5, workMaxMs: 2 });

function readings(rate: number, seconds: number, lag: (t: number) => number, kept = 1): Reading[] {
  const out: Reading[] = [];
  for (let t = 0; t <= seconds; t++) out.push({ tS: t, stats: stats(Math.round(t * rate * kept), 100 + t * rate, lag(t), lag(t) * t * rate * kept), renders: t * 30 });
  return out;
}

test("the slope of a line is exact, and too few points give none", () => {
  expect(slope([0, 1, 2, 3], [1, 3, 5, 7])).toBeCloseTo(2, 12);
  expect(slope([0, 1], [1, 3])).toBeNull();
  expect(slope([1, 1, 1], [1, 2, 3])).toBeNull();
});

test("a display that handles every message with a steady delay has no queue growth", () => {
  const r = resultOf("pose", readings(30, 8, () => 4));
  expect(r).toMatchObject({ published: 240, handled: 240, droppedShare: 0, ok: true, idle: false });
  expect(r.lagSlopeMsPerS).toBeCloseTo(0, 9);
  expect(r.workMeanMs).toBeCloseTo(0.5, 9);
  expect(r.rendersPerS).toBeCloseTo(30, 9);
});

test("a delay that keeps growing, or messages that were not handled, is queue growth", () => {
  const growing = resultOf("cloud", readings(30, 8, (t) => 4 + t * (MAX_LAG_SLOPE_MS_PER_S + 5)));
  expect(growing.ok).toBe(false);
  const dropping = resultOf("map", readings(30, 8, () => 4, 0.9));
  expect(dropping.droppedShare).toBeCloseTo(0.1, 6);
  expect(dropping.ok).toBe(false);
});

test("a latched topic with no traffic is idle; any other topic that handled nothing failed", () => {
  const flat = readings(0, 8, () => 0).map((x) => ({ ...x, stats: stats(0, 100, 0, 0) }));
  const latched = resultOf("map", flat, true, true);
  expect(latched.idle).toBe(true);
  expect(latched.ok).toBe(true);
  const silent = resultOf("tf", flat);
  expect(silent.idle).toBe(false);
  expect(silent.ok).toBe(false);
});

test("the scenario runs the viz arm at 10, 30 and 60 Hz and every display of the stage is in the scene", () => {
  expect(SUSTAINED_RATES).toEqual([10, 30, 60]);
  const scenario = SCENARIOS.find((s) => s.name === "sustained-rate");
  expect(scenario?.defaultArms).toEqual(["viz:worker", "viz:main"]);
  const names = SUSTAINED_DISPLAYS.flat().map((d) => d.name);
  for (const d of ["tf", "map", "costmap", "point-cloud", "laser-scan", "path", "pose", "pose-array", "pose-covariance", "odometry", "polygon", "marker", "marker-array"]) expect(names).toContain(d);
  for (const d of ["robot-model-tf", "robot-model-fk", "effort", "image", "image-jpeg", "image-depth", "camera", "image-panel", "image-panel-jpeg", "point-stamped", "range", "wrench", "accel", "twist", "imu", "grid-cells", "temperature", "illuminance", "fluid-pressure", "relative-humidity", "text-log"]) expect(names).toContain(d);
  // Rows that need robot_state_publisher say so, and panel rows are panels.
  expect(SUSTAINED_DISPLAYS.flat().filter((d) => d.robot).map((d) => d.name)).toEqual(["robot-model-tf", "robot-model-fk", "effort"]);
  expect(SUSTAINED_DISPLAYS.flat().filter((d) => d.panel).map((d) => d.name)).toEqual(["image-panel", "image-panel-jpeg"]);
  expect(NAV2_DISPLAYS).toHaveLength(1);
});

test("the table has a row per display", () => {
  const record = {
    mode: "worker",
    scene: "sustained",
    rateHz: 30,
    windowS: 8,
    settleS: 3,
    browser: { renderer: "gpu" },
    load: { before: [0.5, 0.4, 0.3] },
    startedAt: "t",
    displays: [resultOf("pose", readings(30, 8, () => 4))],
  } as unknown as SustainedRecord;
  const text = sustainedTable([record]);
  expect(text).toContain("worker 30 Hz");
  expect(text).toMatch(/pose\s+240\s+240\s+0\.0/);
});
