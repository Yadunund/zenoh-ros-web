// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { ARMS } from "../../bench/src/arms/index.js";
import { vizArm, viewerScene } from "../../bench/src/arms/viz.js";
import { importsThree, LAYER_BUNDLES, THREE_FREE_LAYERS } from "../../bench/src/layer-bench.js";
import { SCENARIOS, selectArms } from "../../bench/src/scenarios.js";
import { ALL_STREAMS, IMAGE, JOINT_STATES } from "../../bench/src/streams.js";

const ctx = { runDir: "/nonexistent", processes: undefined as never, pagesOrigin: "http://127.0.0.1:1", mode: "latency" as const, paint: true };

test("the viz arm has main and worker variants and joins paint-latency and ui-contention", () => {
  expect(ARMS).toContain(vizArm);
  expect(vizArm.variants?.map((v) => v.name)).toEqual(["main", "worker", "main+image-panel", "worker+image-panel"]);
  for (const name of ["paint-latency", "ui-contention"]) {
    const scenario = SCENARIOS.find((s) => s.name === name);
    expect(scenario?.defaultArms, name).toEqual(expect.arrayContaining(["viz:main", "viz:worker"]));
    expect(selectArms(scenario!, ["viz:worker"])[0]?.variant?.name).toBe("worker");
  }
  expect(SCENARIOS.find((s) => s.name === "ui-contention")?.defaultArms).toEqual(["viz:main", "viz:worker"]);
  expect(vizArm.supports.uiContention).toBe(true);
});

test("ui-contention refuses arms that cannot load their page's main thread", async () => {
  const scenario = SCENARIOS.find((s) => s.name === "ui-contention");
  const rerun = selectArms(SCENARIOS.find((s) => s.name === "paint-latency")!, ["rerun"]);
  await expect(scenario!.run({ arms: null, durationS: 1, allowSoftware: false, pages: undefined as never }, 1, rerun)).rejects.toThrow(/cannot put work/);
});

test("the viz arm needs a variant and a stream it can show", async () => {
  await expect(vizArm.start({ ...ctx, streams: [IMAGE], variant: null })).rejects.toThrow(/needs a variant/);
  await expect(vizArm.start({ ...ctx, streams: [JOINT_STATES], variant: { name: "main", delayMs: 0 } })).rejects.toThrow(/needs the image stream/);
});

test("the image panel variants are selectable, show the image alone, and refuse the other scenes", async () => {
  const paint = SCENARIOS.find((s) => s.name === "paint-latency")!;
  expect(selectArms(paint, ["viz:worker+image-panel"])[0]?.variant?.name).toBe("worker+image-panel");
  const variant = { name: "worker+image-panel", delayMs: 0 };
  await expect(vizArm.start({ ...ctx, streams: ALL_STREAMS, variant })).rejects.toThrow(/image stream alone/);
  await expect(vizArm.start({ ...ctx, streams: [], scene: "nav2", variant })).rejects.toThrow(/image stream alone/);
  await expect(vizArm.start({ ...ctx, streams: [IMAGE], variant: { name: "worker+nothing", delayMs: 0 } })).rejects.toThrow(/needs a variant/);
});

test("importsThree finds static and dynamic imports of three and its subpaths, and nothing else", () => {
  expect(importsThree('import{Scene as e}from"three";export{e}')).toBe(true);
  expect(importsThree("import { Scene } from 'three/webgpu';")).toBe(true);
  expect(importsThree('const m=await import("three");')).toBe(true);
  expect(importsThree('import{a}from"./three-helpers.js";const three=1;')).toBe(false);
  expect(importsThree('import{a}from"threejs-other";')).toBe(false);
});

test("every layer that must stay free of three has a bundle to check", () => {
  for (const layer of THREE_FREE_LAYERS) expect(LAYER_BUNDLES[layer], layer).toBeDefined();
});

test("the viz arm shows the image alone, the three soak streams, or the Nav2 scene", () => {
  expect(viewerScene({ streams: [IMAGE] })).toBe("image");
  expect(viewerScene({ streams: ALL_STREAMS })).toBe("soak");
  expect(viewerScene({ streams: [], scene: "nav2" })).toBe("nav2");
  expect(vizArm.supports.memorySoak).toBe(true);
});
