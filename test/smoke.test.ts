// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { expect, test } from "vitest";
import { VERSION, CDR_LAYER, ZENOH_LAYER, ROS_LAYER, VIZ_LAYER } from "../src/index.js";

test("root re-exports every layer", () => {
  expect(VERSION).toBe("0.1.0");
  expect([CDR_LAYER, ZENOH_LAYER, ROS_LAYER, VIZ_LAYER]).toEqual(["cdr", "zenoh", "ros", "viz"]);
});
