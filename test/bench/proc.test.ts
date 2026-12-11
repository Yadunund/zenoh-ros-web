// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { ProcessSet, descendants, isAlive, sleep } from "../../bench/src/proc.js";
import { bridgeParams } from "../../bench/src/arms/rerun.js";

function logPath(): string {
  return path.join(mkdtempSync(path.join(tmpdir(), "bench-proc-")), "p.log");
}

async function waitForChildren(pid: number, n: number): Promise<number[]> {
  for (let i = 0; i < 100; i++) {
    const d = descendants(pid);
    if (d.length >= n) return d;
    await sleep(50);
  }
  throw new Error("children did not start");
}

test("stopping a wrapper stops the processes it started, including ones in other sessions", async () => {
  const set = new ProcessSet();
  const wrapper = set.spawn("wrapper", "sh", ["-c", "sleep 60 & setsid sleep 60 & wait"], { logPath: logPath() });
  const kids = await waitForChildren(wrapper.pid, 2);
  expect(kids.every(isAlive)).toBe(true);
  await set.stopAll();
  expect(kids.some(isAlive)).toBe(false);
  expect(isAlive(wrapper.pid)).toBe(false);
  expect(set.survivors()).toEqual([]);
});

test("a wrapper that has already exited does not hide its children", async () => {
  const set = new ProcessSet();
  const wrapper = set.spawn("wrapper", "sh", ["-c", "sleep 60 & exit 0"], { logPath: logPath() });
  await sleep(300);
  const orphans = (await import("../../bench/src/proc.js")).groupMembers(wrapper.pid);
  expect(orphans.length).toBe(1);
  await set.stopAll();
  expect(orphans.some(isAlive)).toBe(false);
  expect(set.survivors()).toEqual([]);
});

test("the leak guard names a process that ignores SIGTERM and SIGKILL is not needed to find it", async () => {
  const set = new ProcessSet();
  const m = set.spawn("stubborn", "sh", ["-c", "trap '' TERM; sleep 60 & wait"], { logPath: logPath() });
  await waitForChildren(m.pid, 1);
  const left = await set.stop(m, 300);
  expect(left).toEqual([]);
  expect(set.survivors()).toEqual([]);
});

test("rerun variant parameters are appended to the bridge parameters", () => {
  const p = bridgeParams(1, new Set(["bench/image"]), "b", { image_rate_hz: 31 });
  expect(p).toContain("image_rate_hz: 31.0");
});
