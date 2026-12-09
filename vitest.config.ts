// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from "vitest/config";

// Only this repository's tests: bench/external and the pixi environments hold other projects' test files.
// The Live tier (test/live) starts a router and ROS nodes and runs through vitest.live.config.ts.
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], exclude: ["test/live/**", "node_modules/**"] },
});
