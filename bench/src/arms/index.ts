// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Arm } from "../arm.js";
import { appArm } from "./app.js";
import { foxgloveArm } from "./foxglove.js";
import { lichtblickArm } from "./lichtblick.js";
import { rerunArm } from "./rerun.js";
import { sseArm } from "./sse.js";
import { vizArm } from "./viz.js";
import { zenohArm } from "./zenoh.js";

/** Every arm the harness knows. A new arm is one module that implements Arm, listed here. */
export const ARMS: Arm[] = [sseArm, foxgloveArm, rerunArm, lichtblickArm, zenohArm, vizArm, appArm];

export function armByName(name: string): Arm {
  const arm = ARMS.find((a) => a.name === name);
  if (!arm) throw new Error(`unknown arm "${name}"; known: ${ARMS.map((a) => a.name).join(", ")}`);
  return arm;
}
