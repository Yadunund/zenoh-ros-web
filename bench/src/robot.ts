// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The robot of the RobotModel scenarios: the Panda arm's description from moveit_resources (DAE
// meshes), served over HTTP for `package://` URLs by the page server (see pages.ts), and
// robot_state_publisher, which publishes the description on /robot_description and turns /joint_states
// into TF.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { envPrefix } from "./paths.js";
import { ProcessSet, sleep, waitForLog, type Managed } from "./proc.js";
import { SHARE_PATH } from "./pages.js";

export const ROBOT_PACKAGE = "moveit_resources_panda_description";

/** The package-to-URL map a page passes to the RobotModel display so that `package://` meshes load from the page server. */
export function robotPackageUrls(origin: string): Record<string, string> {
  return { [ROBOT_PACKAGE]: `${origin}${SHARE_PATH}/${ROBOT_PACKAGE}` };
}

/** Starts robot_state_publisher with the Panda description (a parameter file written under `runDir`). */
export async function startRobotStatePublisher(processes: ProcessSet, env: Record<string, string>, runDir: string): Promise<Managed> {
  const prefix = envPrefix();
  const urdf = readFileSync(path.join(prefix, "share", ROBOT_PACKAGE, "urdf", "panda.urdf"), "utf8");
  mkdirSync(runDir, { recursive: true });
  const params = path.join(runDir, "robot_state_publisher.yaml");
  const indented = urdf
    .split("\n")
    .map((l) => `      ${l}`)
    .join("\n");
  writeFileSync(params, `robot_state_publisher:\n  ros__parameters:\n    robot_description: |\n${indented}\n`);
  const rsp = processes.spawn("robot_state_publisher", path.join(prefix, "lib", "robot_state_publisher", "robot_state_publisher"), ["--ros-args", "--params-file", params], { env, logPath: path.join(runDir, "robot_state_publisher.log") });
  await waitForLog(rsp, /./, 20000).catch(() => undefined);
  await sleep(1500);
  return rsp;
}
