// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config({ ignores: ["dist", "node_modules", ".browsers", "out"] }, js.configs.recommended, ...tseslint.configs.recommended);
