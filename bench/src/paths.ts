// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const BENCH_DIR = path.join(REPO_ROOT, "bench");
export const RESULTS_DIR = path.join(BENCH_DIR, "results");
export const BUILD_DIR = path.join(BENCH_DIR, "build");
export const PAGES_OUT = path.join(BUILD_DIR, "pages");
export const PUBLISHER_BIN = path.join(BUILD_DIR, "publisher", "bench_publisher");
export const SCENE_PUBLISHER_BIN = path.join(BUILD_DIR, "publisher", "scene_publisher");
/** The interactive marker server of the interactive-markers tests (bench/publisher/src/interactive_server.cpp). */
export const INTERACTIVE_SERVER_BIN = path.join(BUILD_DIR, "publisher", "interactive_server");
/** Built where point_cloud_transport and compressed_depth_image_transport are installed (the bench environment). */
export const WIRE_PUBLISHER_BIN = path.join(BUILD_DIR, "publisher", "wire_publisher");
export const SINK_BIN = path.join(BUILD_DIR, "publisher", "bench_sink");
// BENCH_BRIDGE_INSTALL selects another rerun_ros_bridge install (for example a second commit).
export const BRIDGE_INSTALL = process.env["BENCH_BRIDGE_INSTALL"] ?? path.join(BUILD_DIR, "bridge", "install");
export const BLUEPRINT_DIR = path.join(BUILD_DIR, "blueprints");
export const EXTERNAL_DIR = path.join(BENCH_DIR, "external");
export const RERUN_BRIDGE_PIN = path.join(BENCH_DIR, "rerun_ros_bridge.commit");
export const ZENOH_PICO_PIN = path.join(BENCH_DIR, "zenoh_pico.commit");
export const ZENOH_NOSTD_PIN = path.join(BENCH_DIR, "zenoh_nostd.commit");

export function envPrefix(): string {
  const p = process.env["CONDA_PREFIX"];
  if (!p) throw new Error("CONDA_PREFIX is not set; run through pixi run bench");
  return p;
}
export const FIXTURES_DIR = path.join(REPO_ROOT, "test", "fixtures", "cdr");
export const CODEC_PAYLOADS = path.join(BUILD_DIR, "codec-payloads");
