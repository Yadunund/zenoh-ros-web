// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The wire publishers of the screenshot and soak runs: wire_publisher's depth camera at 320 x 240,
// as a cloud through point_cloud_transport's draco (14 bits) and zstd plugins and as a depth image
// through compressedDepth rvl, at 2 Hz.

import { existsSync } from "node:fs";
import path from "node:path";
import { WIRE_PUBLISHER_BIN } from "./paths.js";
import { waitForLog, type ProcessSet } from "./proc.js";

/** Whether wire_publisher is built (the bench environment builds it). */
export function wireAvailable(): boolean {
  return existsSync(WIRE_PUBLISHER_BIN);
}

/** Starts the wire publishers and waits until each publishes. */
export async function startWirePublishers(processes: ProcessSet, env: Record<string, string>, runDir: string): Promise<void> {
  const small = ["--width", "320", "--height", "240", "--rate", "2", "--frames", "4"];
  const runs: [string, string[]][] = [
    ["wire-draco", ["cloud", ...small, "--transport", "draco", "--draco-bits", "14"]],
    ["wire-zstd", ["cloud", ...small, "--transport", "zstd"]],
    ["wire-depth", ["depth", ...small, "--format", "rvl"]],
  ];
  for (const [name, args] of runs) {
    const p = processes.spawn(name, WIRE_PUBLISHER_BIN, args, { env, logPath: path.join(runDir, `${name}.log`) });
    await waitForLog(p, /wire_publisher ready/, 120000);
  }
}
