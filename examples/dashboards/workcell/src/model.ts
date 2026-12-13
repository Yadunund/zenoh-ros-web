// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

/** The phases of a cycle, in the numbering of the simulator's `phase` column. */
export const PHASES = ["Approach", "Grasp", "Lift", "Align", "Insert", "Retreat", "Paused", "Stopped", "Recover"] as const;
export const INSERT = 4;
export const HELD = 6;
export const STOPPED = 7;
/** The phases of an undisturbed cycle. */
export const NORMAL_PHASES = [0, 1, 2, 3, 4, 5] as const;

/** Columns of a buffer row: the layout of `/workcell/recordings`. */
export const COLUMNS = ["t", "phase", "rate", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "finger", "tau1", "tau2", "tau3", "tau4", "tau5", "tau6", "tau7", "fx", "fy", "fz", "tx", "ty", "tz", "px", "py", "pz", "tilt"] as const;
export const STRIDE = COLUMNS.length;
export const C = Object.fromEntries(COLUMNS.map((name, i) => [name, i])) as Record<(typeof COLUMNS)[number], number>;

/** Force limits of the insertion controller, newtons. */
export const SEARCH_LIMIT = 35;
export const STOP_LIMIT = 60;
/** What the force sensor reads when the part is gone: it is tared with a part in the hand, so the missing weight shows as a push, newtons. */
export const PART_WEIGHT = 3.4;
/** Depth of a bore, millimetres. */
export const BORE = 30;
/** Height of the tool, millimetres, when the foot of the part meets the housing. */
export const CONTACT_Z = 95;
/** Effort limits of the Panda joints, from its URDF, N m. */
export const TORQUE_LIMITS = [87, 87, 87, 87, 12, 12, 12] as const;

/** Places of the fixtures in the base frame, metres; they match the simulator's. */
export const LAYOUT = {
  tray: [0.42, -0.27], housing: [0.48, 0.2], reject: [0.26, 0.42],
  pitch: 0.07, pegLength: 0.07, pegRadius: 0.012, trayFloor: 0.01, housingTop: 0.045,
} as const;

export function slotXY(origin: readonly [number, number] | readonly number[], slot: number): [number, number] {
  return [(origin[0] ?? 0) + LAYOUT.pitch * ((slot % 3) - 1), (origin[1] ?? 0) + LAYOUT.pitch * (Math.floor(slot / 3) - 0.5)];
}

/** Insertion depth in millimetres for a tool height in metres. */
export const depthOf = (toolZ: number): number => CONTACT_Z - toolZ * 1000;

export type Outcome = "ok" | "retry" | "failed";
