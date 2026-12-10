// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { defineConfig } from "vite";

export default defineConfig({ base: "./", worker: { format: "es" }, oxc: { jsx: { runtime: "automatic" } } });
