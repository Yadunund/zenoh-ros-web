// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The text the Nav2 RViz panels show, as rows of a label and a value: the goal status, the feedback of
// NavigateToPose, NavigateThroughPoses and DockRobot, and the names of the docking states and error
// codes. The wording and precision follow nav2_rviz_plugins (nav2_panel.cpp, docking_panel.cpp, utils.cpp).

import { GoalStatus } from "../ros/index.js";

/** One line of a panel: a label and its value. */
export interface Row {
  /** The label, for example `ETA`. */
  label: string;
  /** The value as shown, with its unit. */
  value: string;
}

/** How a status reads: a word and a tone a view can colour. */
export interface StatusText {
  /** `active`, `reached`, `canceled`, `aborted`, `unknown` or `inactive`. */
  text: string;
  /** `ok` (green in RViz), `warn` (orange), `error` (red) or `neutral`. */
  tone: "ok" | "warn" | "error" | "neutral";
}

/** A `builtin_interfaces/Duration` or `Time`. */
export interface DurationLike {
  /** Whole seconds. */
  sec: number;
  /** Nanoseconds beyond `sec`. */
  nanosec: number;
}

/** A number with `digits` digits after the point, as `std::fixed` with that precision writes it. */
export function fixed(value: number, digits: number): string {
  return value.toFixed(digits);
}

/** The seconds of a duration. */
export function seconds(d: DurationLike): number {
  return d.sec + d.nanosec * 1e-9;
}

/** The goal status word of the panels for an `action_msgs/GoalStatus` value (`getGoalStatusLabel` of utils.cpp). */
export function goalStatusText(status: number | null): StatusText {
  switch (status) {
    case GoalStatus.EXECUTING:
      return { text: "active", tone: "ok" };
    case GoalStatus.SUCCEEDED:
      return { text: "reached", tone: "ok" };
    case GoalStatus.CANCELED:
      return { text: "canceled", tone: "warn" };
    case GoalStatus.ABORTED:
      return { text: "aborted", tone: "error" };
    case GoalStatus.UNKNOWN:
      return { text: "unknown", tone: "neutral" };
    default:
      return { text: "inactive", tone: "neutral" };
  }
}

/** The feedback fields NavigateToPose and NavigateThroughPoses share. */
export interface NavigationFeedback {
  /** Metres to the goal along the plan. */
  distance_remaining: number;
  /** The estimate of the time to the goal. */
  estimated_time_remaining: DurationLike;
  /** Metres between the robot and the path it tracks. */
  position_tracking_error?: number;
  /** Radians between the robot's heading and the path's. */
  heading_tracking_error?: number;
  /** Time since the goal started. */
  navigation_time: DurationLike;
  /** Recoveries run so far. */
  number_of_recoveries: number;
  /** NavigateThroughPoses: the poses not reached yet. */
  number_of_poses_remaining?: number;
}

/**
 * The rows of a navigation feedback: ETA (whole seconds), distance remaining (centimetres), position and heading
 * errors, time taken and recoveries; a NavigateThroughPoses feedback starts with the poses remaining. Without
 * feedback the values are those of an empty message.
 */
export function navigationFeedbackRows(feedback: NavigationFeedback | null, throughPoses = false): Row[] {
  const f = feedback ?? { distance_remaining: 0, estimated_time_remaining: { sec: 0, nanosec: 0 }, position_tracking_error: 0, heading_tracking_error: 0, navigation_time: { sec: 0, nanosec: 0 }, number_of_recoveries: 0, number_of_poses_remaining: 0 };
  const rows: Row[] = [];
  if (throughPoses) rows.push({ label: "Poses remaining", value: String(f.number_of_poses_remaining ?? 0) });
  rows.push(
    { label: "ETA", value: `${fixed(seconds(f.estimated_time_remaining), 0)} s` },
    { label: "Distance remaining", value: `${fixed(f.distance_remaining, 2)} m` },
    { label: "Position error", value: `${fixed(f.position_tracking_error ?? 0, 2)} m` },
    { label: "Heading error", value: `${fixed(f.heading_tracking_error ?? 0, 2)} rad` },
    { label: "Time taken", value: `${fixed(seconds(f.navigation_time), 0)} s` },
    { label: "Recoveries", value: String(f.number_of_recoveries) },
  );
  return rows;
}

/** The docking states of `nav2_msgs/action/DockRobot` feedback by value. */
export const DOCK_STATES: Readonly<Record<number, string>> = {
  0: "none",
  1: "nav. to staging pose",
  2: "initial perception",
  3: "controlling",
  4: "wait for charge",
  5: "retry",
};

/** The error codes of DockRobot and UndockRobot results by value. */
export const DOCK_ERRORS: Readonly<Record<number, string>> = {
  0: "none",
  901: "dock not in database",
  902: "dock not valid",
  903: "failed to stage",
  904: "failed to detect dock",
  905: "failed to control",
  906: "failed to charge",
  999: "unknown",
};

/** The name of a docking state; `none` for a value the action does not define. */
export function dockStateName(state: number): string {
  return DOCK_STATES[state] ?? "none";
}

/** The name of a docking error code; `unknown` for a value the action does not define. */
export function dockErrorName(code: number): string {
  return DOCK_ERRORS[code] ?? "unknown";
}

/** The feedback of `nav2_msgs/action/DockRobot`. */
export interface DockFeedback {
  /** A `DOCK_STATES` value. */
  state: number;
  /** Time since docking started. */
  docking_time: DurationLike;
  /** Retries so far. */
  num_retries: number;
}

/** The rows of a docking feedback: state, time taken (whole seconds) and retries. */
export function dockFeedbackRows(feedback: DockFeedback | null): Row[] {
  const f = feedback ?? { state: 0, docking_time: { sec: 0, nanosec: 0 }, num_retries: 0 };
  return [
    { label: "State", value: dockStateName(f.state) },
    { label: "Time taken", value: `${fixed(seconds(f.docking_time), 0)} s` },
    { label: "Retries", value: String(f.num_retries) },
  ];
}
