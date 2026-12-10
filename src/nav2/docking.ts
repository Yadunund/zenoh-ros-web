// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The model of the Docking panel of nav2_rviz_plugins (docking_panel.cpp), without a view: DockRobot
// by dock id or by dock pose and type, with or without navigating to the staging pose first, UndockRobot
// by dock type, cancel, and the feedback (state, time taken, retries), goal status and result error.
// The dock types are the `dock_plugins` parameter of the docking server.

import { GoalStatus, QoS, type ActionClient, type GoalHandle, type GoalStatusEntry, type Node, type RosSubscription } from "../ros/index.js";
import { registerNav2Definitions } from "./definitions-registry.js";
import { dockErrorName, dockFeedbackRows, goalStatusText, type DockFeedback, type Row, type StatusText } from "./format.js";
import { pluginChoices } from "./parameters.js";
import { poseStampedOf, type PlanarPose } from "./waypoints.js";

/** `pre-initial` until a docking or undocking server exists; `idle`; `docking` or `undocking` while a goal of the panel runs. */
export type DockingState = "pre-initial" | "idle" | "docking" | "undocking";

/** The labels and states of the panel's controls. */
export interface DockingControls {
  /** Dock robot / Cancel docking. */
  dock: {
    /** Its text. */
    label: string;
    /** Whether it can be pressed. */
    enabled: boolean;
  };
  /** Undock robot / Cancel undocking. */
  undock: {
    /** Its text. */
    label: string;
    /** Whether it can be pressed. */
    enabled: boolean;
  };
  /** The fields (dock id, type, pose, the two switches). */
  fields: boolean;
}

/** The controls of a state, as docking_panel.cpp's state machine assigns them. */
export function dockingControls(state: DockingState): DockingControls {
  switch (state) {
    case "pre-initial":
      return { dock: { label: "Dock robot", enabled: false }, undock: { label: "Undock robot", enabled: false }, fields: false };
    case "idle":
      return { dock: { label: "Dock robot", enabled: true }, undock: { label: "Undock robot", enabled: true }, fields: true };
    case "docking":
      return { dock: { label: "Cancel docking", enabled: true }, undock: { label: "Undock robot", enabled: false }, fields: true };
    case "undocking":
      return { dock: { label: "Dock robot", enabled: false }, undock: { label: "Cancel undocking", enabled: true }, fields: true };
  }
}

/** The fields of the panel. */
export interface DockingForm {
  /** Dock by id (true) or by pose and type (false). Default true. */
  useDockId: boolean;
  /** The dock id. */
  dockId: string;
  /** The dock type; empty for the first of `dockTypes`. */
  dockType: string;
  /** The dock pose in `map`: x, y and yaw as typed (empty strings are missing values). */
  pose: {
    /** Metres. */
    x: string;
    /** Metres. */
    y: string;
    /** Radians. */
    yaw: string;
  };
  /** Navigate to the staging pose before docking. Default true. */
  navigateToStaging: boolean;
}

/** What a view shows. */
export interface DockingSnapshot {
  /** The state. */
  state: DockingState;
  /** The controls in that state. */
  controls: DockingControls;
  /** The fields. */
  form: DockingForm;
  /** The dock types offered (`Default` first until one is used, as the panel). */
  dockTypes: string[];
  /** `Feedback:` of the panel. */
  goalStatus: StatusText;
  /** The error of the last result in brackets (`(failed to detect dock)`), or empty. */
  result: string;
  /** The feedback rows. */
  feedback: Row[];
  /** A message about the last press (a missing field, no server), or empty. */
  note: string;
}

/** Options of `DockingController`. */
export interface DockingControllerOptions {
  /** Action names; defaults `dock_robot` and `undock_robot`. */
  actions?: {
    /** DockRobot. */
    dock?: string;
    /** UndockRobot. */
    undock?: string;
  };
  /** The docking server's node name, whose `dock_plugins` lists the dock types; default `docking_server`. */
  server?: string;
  /** How long to wait for an action server, in milliseconds. Default 5000. */
  serverTimeoutMs?: number;
  /** The wall clock in milliseconds; default `Date.now`. */
  now?: () => number;
}

type Goal = Record<string, unknown>;
type DockResult = { success: boolean; error_code: number };

/** The Docking panel's model. */
export class DockingController {
  private stateValue: DockingState = "pre-initial";
  private readonly dockClient: ActionClient<Goal, DockResult, unknown>;
  private readonly undockClient: ActionClient<Goal, DockResult, unknown>;
  private readonly subscriptions: RosSubscription[] = [];
  private readonly unlisten: (() => void)[] = [];
  private readonly listeners = new Set<(s: DockingSnapshot) => void>();
  private form: DockingForm = { useDockId: true, dockId: "", dockType: "", pose: { x: "", y: "", yaw: "" }, navigateToStaging: true };
  private types: string[] = [];
  private goalStatus: StatusText = goalStatusText(null);
  private result = "";
  private feedback: Row[] = dockFeedbackRows(null);
  private note = "";
  private goal: GoalHandle<DockResult, unknown> | null = null;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** Creates the action clients and the feedback and status subscriptions on `node`. */
  constructor(
    private readonly node: Node,
    private readonly options: DockingControllerOptions = {},
  ) {
    registerNav2Definitions(node);
    const dock = options.actions?.dock ?? "dock_robot";
    this.dockClient = node.createActionClient<Goal, DockResult, unknown>(dock, "nav2_msgs/action/DockRobot");
    this.undockClient = node.createActionClient<Goal, DockResult, unknown>(options.actions?.undock ?? "undock_robot", "nav2_msgs/action/UndockRobot");
    this.subscriptions.push(node.createSubscription<{ feedback: DockFeedback }>(`${dock}/_action/feedback`, "nav2_msgs/action/DockRobot_FeedbackMessage", (m) => this.onFeedback(m.feedback), { qos: QoS.default }));
    this.unlisten.push(
      this.dockClient.onGoalStatuses((s) => this.onStatuses(s, true)),
      this.undockClient.onGoalStatuses((s) => this.onStatuses(s, false)),
    );
  }

  /** The current state. */
  get state(): DockingState {
    return this.stateValue;
  }

  /** Waits for a docking or undocking server, then enters `idle` and reads the dock types from the docking server. */
  start(): void {
    const poll = async (): Promise<void> => {
      if (this.closed || this.stateValue !== "pre-initial") return;
      if (!this.dockClient.serverIsReady() && !this.undockClient.serverIsReady()) {
        this.timer = setTimeout(() => void poll(), 500);
        return;
      }
      this.stateValue = "idle";
      this.emit();
      if (this.dockClient.serverIsReady()) await this.loadDockTypes();
    };
    void poll();
  }

  /** Reads the dock types (`Default` and the server's `dock_plugins`) again. */
  async loadDockTypes(): Promise<void> {
    const types = await pluginChoices(this.node, this.options.server ?? "docking_server", "dock_plugins");
    if (this.closed) return;
    this.types = types;
    this.emit();
  }

  /** Reports every change; returns a function that stops the reports. */
  onChange(listener: (s: DockingSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What a view shows now. */
  snapshot(): DockingSnapshot {
    return {
      state: this.stateValue,
      controls: dockingControls(this.stateValue),
      form: { ...this.form, pose: { ...this.form.pose } },
      dockTypes: this.types.slice(),
      goalStatus: this.goalStatus,
      result: this.result,
      feedback: this.feedback.slice(),
      note: this.note,
    };
  }

  private emit(): void {
    if (this.closed) return;
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
  }

  /** Changes fields of the form. */
  setForm(form: Partial<Omit<DockingForm, "pose">> & { pose?: Partial<DockingForm["pose"]> }): void {
    this.form = { ...this.form, ...form, pose: { ...this.form.pose, ...(form.pose ?? {}) } };
    this.emit();
  }

  /** Sets the dock pose fields from a pose (for example a clicked point). */
  setDockPose(pose: PlanarPose): void {
    this.setForm({ pose: { x: String(pose.x), y: String(pose.y), yaw: String(pose.yaw) } });
  }

  /** The dock type to send: the chosen one, else the first type after `Default` is dropped (as the panel drops it on first use). */
  private takeDockType(): string | null {
    const i = this.types.indexOf("Default");
    if (i >= 0) this.types.splice(i, 1);
    if (this.types.length === 0) return null;
    return this.form.dockType !== "" && this.types.includes(this.form.dockType) ? this.form.dockType : (this.types[0] as string);
  }

  /** The Dock robot / Cancel docking button. */
  async pressDock(): Promise<void> {
    if (this.stateValue === "docking") return this.cancel();
    if (this.stateValue !== "idle") return;
    const f = this.form;
    let goal: Goal;
    if (f.useDockId) {
      if (f.dockId.trim() === "") return this.fail("Dock id is empty.");
      goal = { use_dock_id: true, dock_id: f.dockId.trim(), navigate_to_staging_pose: f.navigateToStaging };
    } else {
      if (f.pose.x.trim() === "" || f.pose.y.trim() === "" || f.pose.yaw.trim() === "") return this.fail("Dock pose is empty.");
      const type = this.takeDockType();
      if (type === null) return this.fail("No dock types are known.");
      const pose = poseStampedOf({ frameId: "map", x: Number(f.pose.x), y: Number(f.pose.y), yaw: Number(f.pose.yaw) }, this.stamp());
      goal = { use_dock_id: false, dock_pose: pose, dock_type: type, navigate_to_staging_pose: f.navigateToStaging };
    }
    this.note = "";
    this.stateValue = "docking";
    this.emit();
    await this.run(this.dockClient, goal, "dock_robot");
  }

  /** The Undock robot / Cancel undocking button. */
  async pressUndock(): Promise<void> {
    if (this.stateValue === "undocking") return this.cancel();
    if (this.stateValue !== "idle") return;
    const type = this.takeDockType();
    if (type === null) return this.fail("No dock types are known.");
    this.note = "";
    this.stateValue = "undocking";
    this.emit();
    await this.run(this.undockClient, { dock_type: type }, "undock_robot");
  }

  private fail(note: string): void {
    this.note = note;
    this.emit();
  }

  private stamp(): { sec: number; nanosec: number } {
    const ms = (this.options.now ?? Date.now)();
    const sec = Math.floor(ms / 1000);
    return { sec, nanosec: Math.round((ms - sec * 1000) * 1e6) };
  }

  private async run(client: ActionClient<Goal, DockResult, unknown>, goal: Goal, what: string): Promise<void> {
    if (!(await client.waitForServer(this.options.serverTimeoutMs ?? 5000))) {
      this.note = `${what} action server is not available.`;
      this.toIdle();
      return;
    }
    let handle: GoalHandle<DockResult, unknown>;
    try {
      handle = await client.sendGoal(goal);
    } catch (e) {
      this.note = e instanceof Error ? e.message : String(e);
      this.toIdle();
      return;
    }
    this.goal = handle;
    try {
      const { result } = await handle.result;
      if (this.goal !== handle) return;
      this.result = result.success ? "" : `(${dockErrorName(result.error_code)})`;
    } catch {
      // The client closed or the result did not come; the state still returns to idle.
    }
    if (this.goal === handle) {
      this.goal = null;
      this.toIdle();
    }
  }

  private toIdle(): void {
    this.stateValue = this.closed ? this.stateValue : "idle";
    this.emit();
  }

  /** Cancels the panel's goal; the panel returns to `idle`. */
  async cancel(): Promise<void> {
    const handle = this.goal;
    this.goal = null;
    this.toIdle();
    await handle?.cancel().catch(() => undefined);
  }

  private onFeedback(f: DockFeedback): void {
    this.feedback = dockFeedbackRows(f);
    this.emit();
  }

  private onStatuses(statuses: GoalStatusEntry[], dock: boolean): void {
    const last = statuses[statuses.length - 1];
    if (!last) return;
    this.goalStatus = goalStatusText(last.status);
    // The panel clears the feedback once docking succeeded.
    if (dock && last.status === GoalStatus.SUCCEEDED) this.feedback = dockFeedbackRows(null);
    this.emit();
  }

  /** Withdraws the clients and subscriptions. A running goal keeps running on the server. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const u of this.unlisten) u();
    for (const s of this.subscriptions) s.close();
    this.dockClient.close();
    this.undockClient.close();
    this.listeners.clear();
  }
}
