// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { VERSION, CDR_LAYER, ZENOH_LAYER, ROS_LAYER, VIZ_LAYER } from "../src/index.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string; files: string[] };

test("the package carries the notices that the licences of the code in it require", () => {
  expect(pkg.files).toContain("NOTICE");
});

test("root re-exports every layer", () => {
  expect(VERSION).toBe(pkg.version);
  expect([CDR_LAYER, ZENOH_LAYER, ROS_LAYER, VIZ_LAYER]).toEqual(["cdr", "zenoh", "ros", "viz"]);
});
