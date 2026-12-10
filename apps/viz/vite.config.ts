// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The build of the app. `appBuildConfig` is also what the benchmark harness (bench/src/pages.ts) builds
// for its `app` arm, with the library taken from the repository's sources instead of its installed
// package, so the same app code runs in both.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type InlineConfig } from "vite";

export const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const LIBRARY_SOURCE = path.resolve(APP_ROOT, "../../src");

export interface AppBuildOptions {
  outDir: string;
  /** Resolve `zenoh-ros-web/*` to the library's TypeScript sources instead of the installed package. */
  librarySource?: boolean;
  /** Keep the output unminified (the benchmark pages are). */
  minify?: boolean;
}

export function appBuildConfig(opts: AppBuildOptions): InlineConfig {
  const alias = opts.librarySource
    ? [
        { find: /^zenoh-ros-web\/viz\/tf$/, replacement: path.join(LIBRARY_SOURCE, "viz/tf/index.ts") },
        ...(["cdr", "zenoh", "ros", "viz"] as const).map((layer) => ({ find: new RegExp(`^zenoh-ros-web/${layer}$`), replacement: path.join(LIBRARY_SOURCE, layer, "index.ts") })),
        { find: /^zenoh-ros-web$/, replacement: path.join(LIBRARY_SOURCE, "index.ts") },
      ]
    : [];
  return {
    root: APP_ROOT,
    base: "./",
    configFile: false,
    logLevel: "warn",
    resolve: { alias },
    build: { outDir: opts.outDir, emptyOutDir: true, minify: opts.minify ?? true, target: "es2022" },
    worker: { format: "es" },
  };
}

export default defineConfig(appBuildConfig({ outDir: path.join(APP_ROOT, "dist") }));
