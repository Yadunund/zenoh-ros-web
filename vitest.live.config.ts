// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from "vitest/config";

// The Live tier: tests that start a private rmw_zenohd and ROS demo nodes. They run one file at a
// time and skip themselves when the ROS installation is missing.
export default defineConfig({
  test: { include: ["test/live/**/*.test.ts"], fileParallelism: false, testTimeout: 60_000, hookTimeout: 60_000 },
});
