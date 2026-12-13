// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import type { Commands, Outcome } from "./commands";
import type { Action, Fleet, Robot } from "./fleet";
import type { Link } from "./link";
import type { Floor } from "./map/floor";

/** What the views share: the model, the selection, the armed tool and the last thing said to the operator. */
export interface App {
  fleet: Fleet;
  commands: Commands;
  floor: Floor;
  link: Link;
  selected: number;
  /** The tool the next press on the floor drives, for the selected robot. */
  tool: "goal" | "pose" | null;
  notice: { text: string; tone: "wait" | "ok" | "bad"; at: number } | null;
  /** The last fleet stop or release that did not get through, until one does. */
  stopFailed: { on: boolean; why: string } | null;
  /** When this page last sent a fleet stop, on the performance clock. */
  stopSentAt: number;
  stopFleet(on: boolean): Promise<void>;
  select(id: number): void;
  arm(tool: "goal" | "pose" | null): void;
  /** Runs a command and reports its outcome: "AMR 03: Going to C2". */
  run(subject: string, what: string, command: Promise<Outcome>): Promise<Outcome>;
  /** Remembers that a goal is on its way, so the robot's own answer is reported. */
  expect(r: Robot): void;
}

export const FIX: Record<Exclude<Action, "">, string> = { detour: "Approve detour", relocalise: "Relocalise", charge: "Send to charge" };

export function fix(app: App, r: Robot): void {
  if (r.action === "charge") void app.run(`AMR ${r.no}`, "sending to charge", app.commands.charge(r));
  else if (r.action) void app.run(`AMR ${r.no}`, r.action === "detour" ? "approving a detour" : "relocalising", app.commands.recover(r));
}
