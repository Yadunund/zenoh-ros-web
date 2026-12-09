// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["apps", "examples", "dist", ".pixi", "node_modules", "coverage", "bench/.browsers", "bench/build", "bench/external", "bench/results", "docs/api"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
