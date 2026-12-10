// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The model of the Nav2 panel of nav2_rviz_plugins (nav2_panel.cpp), without a view: the lifecycle
// buttons (Startup / Reset, Pause / Resume through the lifecycle manager), NavigateToPose from a goal
// tool or from typed values, the waypoint mode that accumulates goals and then runs FollowWaypoints
// (with a loop count, pausing and resuming) or NavigateThroughPoses, cancel, and the feedback and goal
// status of the actions. A view reads `snapshot()` and calls the methods; `navigatorControls` is the
// label and enabled state of every control in each state, as the panel's state machine assigns them.

import { GoalStatus, QoS, type ActionClient, type GoalHandle, type GoalStatusEntry, type Node, type RosPublisher, type RosSubscription } from "../ros/index.js";
import { registerNav2Definitions } from "./definitions-registry.js";
import { goalStatusText, navigationFeedbackRows, type NavigationFeedback, type Row, type StatusText } from "./format.js";
import { LifecycleManagerClient, type SystemStatus } from "./lifecycle.js";
import { poseStampedOf, waypointMarkers, type PlanarPose } from "./waypoints.js";

/**
 * The states of the panel. `pre-initial`: the lifecycle state is not known yet. `initial`: the nodes are
 * inactive. `idle`: active, no goal of the panel runs. `running`: a NavigateToPose goal of the panel runs.
 * `paused`: the nodes were paused. `accumulating`: waypoint mode, collecting poses. `waypoints`: FollowWaypoints
 * runs. `through-poses`: NavigateThroughPoses runs. `waypoints-paused`: waypoint following was paused.
 */
export type NavigatorState = "pre-initial" | "initial" | "idle" | "running" | "paused" | "accumulating" | "waypoints" | "through-poses" | "waypoints-paused";

/** One button of the panel. */
export interface ButtonControl {
  /** Its text. */
  label: string;
  /** Whether it can be pressed. */
  enabled: boolean;
  /** What pressing it does. */
  tooltip: string;
}

/** The label and state of every control of the panel. */
export interface NavigatorControls {
  /** Startup, Reset, Cancel or Cancel Accumulation. */
  startReset: ButtonControl;
  /** Pause, Resume or Start NavigateThroughPoses. */
  pauseResume: ButtonControl;
  /** Waypoint mode, or Start Waypoint Following. */
  mode: ButtonControl;
  /** Pause or resume waypoint following. */
  pauseWaypoints: ButtonControl;
  /** Add a pose to the list. */
  addPose: boolean;
  /** Remove the selected pose. */
  removePose: boolean;
  /** Save the waypoints. */
  save: boolean;
  /** Load waypoints. */
  load: boolean;
  /** The loop count field. */
  loops: boolean;
  /** The "store initial pose" switch. */
  storeInitialPose: boolean;
  /** Send the typed NavigateToPose goal. */
  navToPose: boolean;
  /** The tab that is enabled: the typed NavigateToPose goal, the waypoint list, or none. */
  tab: "nav-to-pose" | "waypoints" | null;
}

const MSG = {
  startup: "Configure and activate all nav2 lifecycle nodes",
  shutdown: "Deactivate and cleanup all nav2 lifecycle nodes",
  cancel: "Cancel navigation",
  pause: "Deactivate all nav2 lifecycle nodes",
  resume: "Activate all nav2 lifecycle nodes",
  singleGoal: "Change to waypoint Following / nav through poses style navigation",
  waypointGoal: "Start following waypoints",
  ntpGoal: "Start navigating through poses",
  cancelWaypoint: "Cancel waypoint / viapoint accumulation mode",
} as const;

const MODE_LABEL = "Waypoint Following / NavigateThroughPoses Mode";
const NTP_LABEL = "Start NavigateThroughPoses";
const WP_LABEL = "Start Waypoint Following";
const PAUSE_WP = "Pause Waypoint Following";

const b = (label: string, enabled: boolean, tooltip = ""): ButtonControl => ({ label, enabled, tooltip });

/** The controls of a state, as nav2_panel.cpp's state machine assigns them. */
export function navigatorControls(state: NavigatorState): NavigatorControls {
  const off = { addPose: false, removePose: false, save: false, load: false, loops: false, storeInitialPose: false };
  switch (state) {
    case "pre-initial":
      return { startReset: b("Startup", false), pauseResume: b("Pause", false), mode: b(MODE_LABEL, false), pauseWaypoints: b(PAUSE_WP, false), ...off, navToPose: false, tab: null };
    case "initial":
      return { startReset: b("Startup", true, MSG.startup), pauseResume: b("Pause", false), mode: b(MODE_LABEL, false), pauseWaypoints: b(PAUSE_WP, false), ...off, navToPose: false, tab: null };
    case "idle":
      return { startReset: b("Reset", true, MSG.shutdown), pauseResume: b("Pause", true, MSG.pause), mode: b(MODE_LABEL, true, MSG.singleGoal), pauseWaypoints: b(PAUSE_WP, false), ...off, navToPose: true, tab: "nav-to-pose" };
    case "running":
      return { startReset: b("Cancel", true, MSG.cancel), pauseResume: b("Pause", false), mode: b(MODE_LABEL, false), pauseWaypoints: b(PAUSE_WP, false), ...off, navToPose: false, tab: "nav-to-pose" };
    case "paused":
      return { startReset: b("Reset", true, MSG.shutdown), pauseResume: b("Resume", true, MSG.resume), mode: b("", false), pauseWaypoints: b(PAUSE_WP, false), ...off, navToPose: false, tab: null };
    case "accumulating":
      return {
        startReset: b("Cancel Accumulation", true, MSG.cancelWaypoint),
        pauseResume: b(NTP_LABEL, true, MSG.ntpGoal),
        mode: b(WP_LABEL, true, MSG.waypointGoal),
        pauseWaypoints: b(PAUSE_WP, false),
        addPose: true,
        removePose: true,
        save: true,
        load: true,
        loops: true,
        storeInitialPose: true,
        navToPose: false,
        tab: "waypoints",
      };
    case "waypoints":
      return { startReset: b("Cancel", true, MSG.cancel), pauseResume: b(NTP_LABEL, false, MSG.ntpGoal), mode: b(WP_LABEL, false, MSG.waypointGoal), pauseWaypoints: b(PAUSE_WP, true), ...off, navToPose: false, tab: "waypoints" };
    case "through-poses":
      return { startReset: b("Cancel", true, MSG.cancel), pauseResume: b(NTP_LABEL, false, MSG.ntpGoal), mode: b(WP_LABEL, false, MSG.waypointGoal), pauseWaypoints: b(PAUSE_WP, false), ...off, navToPose: false, tab: "waypoints" };
    case "waypoints-paused":
      return { startReset: b("Cancel", true, MSG.cancel), pauseResume: b(NTP_LABEL, false), mode: b(WP_LABEL, false), pauseWaypoints: b("Resume WaypointFollowing", true), ...off, save: true, navToPose: false, tab: "waypoints" };
  }
}

/**
 * Checks the text of the loop count as the panel does: empty is 0; a letter, a space or punctuation (a sign
 * included) makes it invalid; a value beyond the 32-bit range becomes the largest one. `value` is the count
 * to use, `text` what the field should show, `note` the message for the user.
 */
export function checkLoops(text: string): {
  /** False when the text is not a count. */
  valid: boolean;
  /** The count; 0 when invalid. */
  value: number;
  /** The text the field shows afterwards. */
  text: string;
  /** A message for the user, or null. */
  note: string | null;
} {
  if (text === "") return { valid: true, value: 0, text: "0", note: null };
  if (/[^0-9]/.test(text)) return { valid: false, value: 0, text, note: "Note: Set a valid value for the loop" };
  const n = Number(text);
  if (n > 2147483647) return { valid: true, value: 2147483647, text: "2147483647", note: "Note: Loop value out of range, setting max possible value" };
  return { valid: true, value: n, text, note: null };
}

/** What a view shows. */
export interface NavigatorSnapshot {
  /** The state of the panel. */
  state: NavigatorState;
  /** The controls in that state, with the loop count's effect applied. */
  controls: NavigatorControls;
  /** `Navigation:` of the panel: the lifecycle state of the managed nodes. */
  navigation: "active" | "inactive" | "unknown";
  /** The managers' states by name, for a panel that shows more than one. */
  managers: Record<string, "active" | "inactive" | "unknown">;
  /** `Feedback:` of the panel: the status of the latest goal of either navigator. */
  goalStatus: StatusText;
  /** The feedback rows (ETA, distance remaining, ...), with Waypoint and Loop while waypoints loop. */
  feedback: Row[];
  /** The panel's note line (`Note: ...`), or empty. */
  note: string;
  /** The accumulated poses, in order. */
  poses: PlanarPose[];
  /** The loop count field. */
  loops: string;
  /** The "store initial pose" switch. */
  storeInitialPose: boolean;
  /** The behaviour tree file of the goals; empty for the navigator's default. */
  behaviorTree: string;
  /** The typed NavigateToPose goal. */
  navToPose: PlanarPose;
  /** The waypoint FollowWaypoints is at, from 0. */
  goalIndex: number;
  /** Completed loops of waypoint following. */
  loopCount: number;
}

/** Options of `Nav2Navigator`. */
export interface Nav2NavigatorOptions {
  /** The lifecycle managers whose nodes Startup, Reset, Pause and Resume drive; the first is the panel's `Navigation:`. Default `["lifecycle_manager_nav2"]`. */
  lifecycleManagers?: string[];
  /** Action names; defaults `navigate_to_pose`, `navigate_through_poses` and `follow_waypoints`. */
  actions?: {
    /** NavigateToPose. */
    navigateToPose?: string;
    /** NavigateThroughPoses. */
    navigateThroughPoses?: string;
    /** FollowWaypoints. */
    followWaypoints?: string;
  };
  /** The topic of the waypoint markers; default `waypoints`. Null publishes none. */
  markersTopic?: string | null;
  /** The robot's pose in `frame`, for "store initial pose" (the panel looks up `base_footprint` in TF); null when it is not known. */
  robotPose?: (frame: string) => Promise<PlanarPose | null>;
  /** How long to wait for an action server, in milliseconds. Default 5000, as the panel. */
  serverTimeoutMs?: number;
  /** The wall clock in milliseconds; default `Date.now`. */
  now?: () => number;
}

type Goal = Record<string, unknown>;
type Kind = "to-pose" | "through-poses" | "waypoints";

const EMPTY_POSE: PlanarPose = { frameId: "map", x: 0, y: 0, yaw: 0 };

/** The Nav2 panel's model: create it with a node, call `start()`, and drive it from a view. */
export class Nav2Navigator {
  private stateValue: NavigatorState = "pre-initial";
  private readonly managers: LifecycleManagerClient[];
  private readonly managerStates: Record<string, "active" | "inactive" | "unknown"> = {};
  private readonly toPose: ActionClient<Goal, unknown, unknown>;
  private readonly throughPoses: ActionClient<Goal, unknown, unknown>;
  private readonly followWaypoints: ActionClient<Goal, unknown, unknown>;
  private readonly subscriptions: RosSubscription[] = [];
  private readonly markers: RosPublisher<unknown> | null;
  private readonly listeners = new Set<(s: NavigatorSnapshot) => void>();
  private readonly unlisten: (() => void)[] = [];
  private goals: Partial<Record<Kind, GoalHandle<unknown, unknown>>> = {};
  private accumulated: PlanarPose[] = [];
  private stored: PlanarPose[] = [];
  private loopText = "0";
  private loopNo = "0";
  private loopsValid = true;
  private loopCount = 0;
  private loopCounterStop = true;
  private goalIndex = 0;
  private storeInitial = false;
  private initialPoseStored = false;
  private goalStatus: StatusText = goalStatusText(null);
  private feedback: Row[] = navigationFeedbackRows(null, true);
  private note = "";
  private bt = "";
  private navTarget: PlanarPose = { ...EMPTY_POSE };
  private closed = false;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;

  /** Creates the clients, subscriptions and the marker publisher on `node`. */
  constructor(
    private readonly node: Node,
    private readonly options: Nav2NavigatorOptions = {},
  ) {
    registerNav2Definitions(node);
    const names = options.lifecycleManagers ?? ["lifecycle_manager_nav2"];
    this.managers = names.map((n) => new LifecycleManagerClient(node, n));
    for (const n of names) this.managerStates[n] = "unknown";
    const a = options.actions ?? {};
    const toPoseName = a.navigateToPose ?? "navigate_to_pose";
    const ntpName = a.navigateThroughPoses ?? "navigate_through_poses";
    this.toPose = node.createActionClient<Goal, unknown, unknown>(toPoseName, "nav2_msgs/action/NavigateToPose");
    this.throughPoses = node.createActionClient<Goal, unknown, unknown>(ntpName, "nav2_msgs/action/NavigateThroughPoses");
    this.followWaypoints = node.createActionClient<Goal, unknown, unknown>(a.followWaypoints ?? "follow_waypoints", "nav2_msgs/action/FollowWaypoints");
    // The feedback of every goal of the two navigators, whoever sent it, as the panel subscribes to the feedback topics.
    this.subscriptions.push(
      node.createSubscription<{ feedback: NavigationFeedback }>(`${toPoseName}/_action/feedback`, "nav2_msgs/action/NavigateToPose_FeedbackMessage", (m) => this.onToPoseFeedback(m.feedback)),
      node.createSubscription<{ feedback: NavigationFeedback }>(`${ntpName}/_action/feedback`, "nav2_msgs/action/NavigateThroughPoses_FeedbackMessage", (m) => this.onThroughPosesFeedback(m.feedback)),
    );
    this.unlisten.push(
      this.toPose.onGoalStatuses((s) => this.onToPoseStatuses(s)),
      this.throughPoses.onGoalStatuses((s) => this.onThroughPosesStatuses(s)),
    );
    this.markers = options.markersTopic === null ? null : node.createPublisher<unknown>(options.markersTopic ?? "waypoints", "visualization_msgs/msg/MarkerArray", { qos: QoS.transientLocal });
  }

  /** The current state. */
  get state(): NavigatorState {
    return this.stateValue;
  }

  /** Asks the lifecycle manager whether the nodes are active until it answers; the panel then enters `idle` or `initial`. */
  start(): void {
    const poll = async (): Promise<void> => {
      if (this.closed || this.stateValue !== "pre-initial") return;
      const first = this.managers[0];
      const status: SystemStatus = first ? await first.isActive(1000) : "active";
      if (this.closed || this.stateValue !== "pre-initial") return;
      if (status === "timeout") {
        this.pollTimer = setTimeout(() => void poll(), 1000);
        return;
      }
      this.setManager(0, status);
      void this.refreshOtherManagers();
      if (status === "active") this.enterIdle();
      else {
        this.goalStatus = goalStatusText(null);
        this.feedback = navigationFeedbackRows(null, true);
        this.set("initial");
      }
    };
    void poll();
  }

  private setManager(i: number, status: SystemStatus): void {
    const name = this.managers[i]?.name;
    if (name !== undefined) this.managerStates[name] = status === "timeout" ? "unknown" : status;
  }

  private async refreshOtherManagers(): Promise<void> {
    for (let i = 1; i < this.managers.length; i++) this.setManager(i, await (this.managers[i] as LifecycleManagerClient).isActive(1000));
    this.emit();
  }

  /** Reports every change; returns a function that stops the reports. */
  onChange(listener: (s: NavigatorSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** What a view shows now. */
  snapshot(): NavigatorSnapshot {
    const controls = navigatorControls(this.stateValue);
    if (this.stateValue === "accumulating") {
      if (!this.loopsValid) controls.mode = { ...controls.mode, enabled: false };
      else if (Number(this.loopNo) > 0) controls.pauseResume = { ...controls.pauseResume, enabled: false };
    }
    const first = this.managers[0]?.name;
    return {
      state: this.stateValue,
      controls,
      navigation: first !== undefined ? (this.managerStates[first] ?? "unknown") : "unknown",
      managers: { ...this.managerStates },
      goalStatus: this.goalStatus,
      feedback: this.feedback.slice(),
      note: this.note,
      poses: this.accumulated.map((p) => ({ ...p })),
      loops: this.loopText,
      storeInitialPose: this.storeInitial,
      behaviorTree: this.bt,
      navToPose: { ...this.navTarget },
      goalIndex: this.goalIndex,
      loopCount: this.loopCount,
    };
  }

  private emit(): void {
    if (this.closed) return;
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
  }

  private set(state: NavigatorState): void {
    this.stateValue = state;
    this.emit();
  }

  private enterIdle(): void {
    this.stateValue = "idle";
    this.emit();
  }

  // ---- buttons ------------------------------------------------------------------------------------

  /** The Startup / Reset / Cancel / Cancel Accumulation button. */
  async pressStartReset(): Promise<void> {
    switch (this.stateValue) {
      case "initial":
        this.enterIdle();
        await this.lifecycle("startup");
        return;
      case "idle":
      case "paused":
        this.set("initial");
        await this.lifecycle("reset");
        return;
      case "running":
      case "waypoints":
      case "through-poses":
      case "waypoints-paused":
        await this.cancel();
        return;
      case "accumulating":
        this.accumulated = [];
        this.publishMarkers();
        this.enterIdle();
        return;
      default:
        return;
    }
  }

  /** The Pause / Resume / Start NavigateThroughPoses button. */
  async pressPauseResume(): Promise<void> {
    switch (this.stateValue) {
      case "idle":
        this.set("paused");
        await this.lifecycle("pause");
        return;
      case "paused":
        this.enterIdle();
        await this.lifecycle("resume");
        return;
      case "accumulating":
        if (!this.snapshot().controls.pauseResume.enabled) return;
        this.set("through-poses");
        await this.startThroughPoses();
        return;
      default:
        return;
    }
  }

  /** The waypoint mode / Start Waypoint Following button. */
  async pressMode(): Promise<void> {
    if (this.stateValue === "idle") {
      this.enterAccumulating();
      return;
    }
    if (this.stateValue === "accumulating" && this.snapshot().controls.mode.enabled) {
      this.set("waypoints");
      await this.startWaypoints();
    }
  }

  /** The Pause / Resume Waypoint Following button. */
  async pressPauseWaypoints(): Promise<void> {
    if (this.stateValue === "waypoints") {
      this.set("waypoints-paused");
      // Pausing cancels the goal and keeps the remaining loops; resuming sends the goal again from the waypoint reached.
      const handle = this.goals.waypoints;
      delete this.goals.waypoints;
      await handle?.cancel().catch(() => undefined);
      this.accumulated = this.stored.slice();
      this.loopNo = String(Math.max(0, Number(this.loopText) - this.loopCount));
      this.note = "Note: Navigation is paused.";
      this.emit();
      return;
    }
    if (this.stateValue === "waypoints-paused") {
      this.set("waypoints");
      await this.startWaypoints();
    }
  }

  private async lifecycle(command: "startup" | "reset" | "pause" | "resume"): Promise<void> {
    const results = await Promise.all(this.managers.map((m) => m[command]()));
    for (let i = 0; i < this.managers.length; i++) {
      if (!results[i]) continue;
      this.setManager(i, command === "startup" || command === "resume" ? "active" : "inactive");
    }
    if (results.some((ok) => !ok)) this.note = `Note: the lifecycle manager did not ${command} the nodes`;
    this.emit();
  }

  private enterAccumulating(): void {
    this.accumulated = [];
    this.stored = [];
    this.loopCount = 0;
    this.loopNo = "0";
    this.loopText = "0";
    this.loopsValid = true;
    this.initialPoseStored = false;
    this.loopCounterStop = true;
    this.goalIndex = 0;
    this.note = "";
    this.navTarget = { ...EMPTY_POSE };
    this.publishMarkers();
    this.set("accumulating");
  }

  // ---- goals --------------------------------------------------------------------------------------

  /**
   * A goal from a goal tool (the panel's Nav2 Goal tool): added to the list in waypoint mode, sent as a
   * NavigateToPose goal otherwise. While paused waypoints are kept, it is refused with a note.
   */
  async addGoal(pose: PlanarPose): Promise<void> {
    if (this.stored.length > 0) {
      this.note = "Note: Cannot set goal in pause state";
      this.emit();
      return;
    }
    if (this.stateValue === "accumulating") {
      this.note = "";
      this.accumulated.push({ ...pose });
      this.publishMarkers();
      this.emit();
      return;
    }
    this.accumulated = [];
    this.publishMarkers();
    await this.navigateTo(pose);
  }

  /** Sends the typed NavigateToPose goal (`setNavToPose` sets it). */
  async sendNavToPose(): Promise<void> {
    if (this.stateValue !== "idle") return;
    await this.navigateTo({ ...this.navTarget });
  }

  /** Sets the typed NavigateToPose goal. */
  setNavToPose(pose: Partial<PlanarPose>): void {
    this.navTarget = { ...this.navTarget, ...pose };
    this.emit();
  }

  /** Sets the behaviour tree file of the goals; empty for the navigator's default. */
  setBehaviorTree(path: string): void {
    this.bt = path;
    this.emit();
  }

  /** Appends a pose to the list (the panel's Add Pose: a pose at the origin of `map`). */
  addPose(pose: PlanarPose = { ...EMPTY_POSE }): void {
    if (this.stateValue !== "accumulating") return;
    this.accumulated.push({ ...pose });
    this.publishMarkers();
    this.emit();
  }

  /** Removes the pose at `index`. */
  removePose(index: number): void {
    if (this.stateValue !== "accumulating" || index < 0 || index >= this.accumulated.length) return;
    this.accumulated.splice(index, 1);
    this.publishMarkers();
    this.emit();
  }

  /** Changes the pose at `index`. */
  updatePose(index: number, pose: Partial<PlanarPose>): void {
    const p = this.accumulated[index];
    if (!p) return;
    this.accumulated[index] = { ...p, ...pose };
    this.publishMarkers();
    this.emit();
  }

  /** Appends loaded poses to the list (the panel's Load). */
  appendPoses(poses: readonly PlanarPose[]): void {
    if (this.stateValue !== "accumulating") return;
    this.accumulated.push(...poses.map((p) => ({ ...p })));
    this.publishMarkers();
    this.emit();
  }

  /** Sets the loop count field; the count is checked as the panel checks it when the field is left. */
  setLoops(text: string): void {
    const c = checkLoops(text.trim());
    this.loopText = c.text;
    this.loopsValid = c.valid;
    if (c.valid) this.loopNo = String(c.value);
    this.note = c.note ?? (this.note.startsWith("Note: Set a valid value") || this.note.startsWith("Note: Loop value") ? "" : this.note);
    this.emit();
  }

  /** Sets the "store initial pose" switch: waypoint following then starts with the robot's pose, so the loops return to it. */
  setStoreInitialPose(on: boolean): void {
    this.storeInitial = on;
    this.emit();
  }

  private stamp(): { sec: number; nanosec: number } {
    const ms = (this.options.now ?? Date.now)();
    const sec = Math.floor(ms / 1000);
    return { sec, nanosec: Math.round((ms - sec * 1000) * 1e6) };
  }

  private async ready(client: ActionClient<Goal, unknown, unknown>, what: string): Promise<boolean> {
    if (await client.waitForServer(this.options.serverTimeoutMs ?? 5000)) return true;
    this.note = `Note: ${what} action server is not available. Is the initial pose set?`;
    this.emit();
    return false;
  }

  private async navigateTo(pose: PlanarPose): Promise<void> {
    if (!(await this.ready(this.toPose, "navigate_to_pose"))) return;
    await this.send("to-pose", this.toPose, { pose: poseStampedOf(pose, this.stamp()), behavior_tree: this.bt });
  }

  private async send(kind: Kind, client: ActionClient<Goal, unknown, unknown>, goal: Goal, onFeedback?: (f: never) => void): Promise<boolean> {
    let handle: GoalHandle<unknown, unknown>;
    try {
      handle = await client.sendGoal(goal, { ...(onFeedback ? { onFeedback: onFeedback as (f: unknown) => void } : {}) });
    } catch (e) {
      this.note = `Note: ${e instanceof Error ? e.message : String(e)}`;
      this.goalInactive(kind, null);
      return false;
    }
    this.goals[kind] = handle;
    if (kind === "to-pose" && this.stateValue === "idle") this.set("running");
    else this.emit();
    void handle.result.then(
      () => this.goalInactive(kind, handle),
      () => this.goalInactive(kind, handle),
    );
    return true;
  }

  /** A goal of the panel finished (or could not be sent): the panel returns to `idle`, as its timer does when the goal is no longer active. */
  private goalInactive(kind: Kind, handle: GoalHandle<unknown, unknown> | null): void {
    // A preempted goal's result can arrive after a newer goal replaced it.
    if (handle && this.goals[kind] !== handle) return;
    delete this.goals[kind];
    const s = this.stateValue;
    if (kind === "to-pose" && s === "running") {
      this.navTarget = { ...EMPTY_POSE };
      this.enterIdle();
    } else if ((kind === "waypoints" && s === "waypoints") || (kind === "through-poses" && s === "through-poses")) {
      this.accumulated = [];
      this.publishMarkers();
      this.enterIdle();
    } else this.emit();
  }

  private async startThroughPoses(): Promise<void> {
    if (!(await this.ready(this.throughPoses, "navigate_through_poses"))) {
      this.goalInactive("through-poses", null);
      return;
    }
    const stamp = this.stamp();
    await this.send("through-poses", this.throughPoses, { poses: { header: { stamp, frame_id: this.accumulated[0]?.frameId ?? "map" }, goals: this.accumulated.map((p) => poseStampedOf(p, stamp)) }, behavior_tree: this.bt });
  }

  private async startWaypoints(): Promise<void> {
    if (this.accumulated.length === 0) {
      this.note = "Note: Uh oh! Someone forgot to select the waypoints";
      this.goalInactive("waypoints", null);
      return;
    }
    const loops = checkLoops(this.loopNo);
    if (!loops.valid) {
      this.goalInactive("waypoints", null);
      return;
    }
    this.note = "";
    if (this.stored.length === 0) {
      this.loopText = this.loopNo;
      if (this.storeInitial) {
        const first = this.accumulated[0] as PlanarPose;
        const initial = (await this.options.robotPose?.(first.frameId)) ?? null;
        if (!initial) {
          this.note = `Note: could not look up the robot's pose in ${first.frameId}`;
          this.goalInactive("waypoints", null);
          return;
        }
        this.accumulated.unshift(initial);
        this.publishMarkers();
        this.initialPoseStored = true;
        if (this.loopCount === 0) this.goalIndex = 1;
      } else if (this.initialPoseStored) this.initialPoseStored = false;
    }
    if (!(await this.ready(this.followWaypoints, "follow_waypoints"))) {
      this.goalInactive("waypoints", null);
      return;
    }
    const stamp = this.stamp();
    const sent = await this.send(
      "waypoints",
      this.followWaypoints,
      { poses: this.accumulated.map((p) => poseStampedOf(p, stamp)), goal_index: this.goalIndex, number_of_loops: Number(this.loopNo) },
      ((f: { current_waypoint: number }) => {
        this.goalIndex = f.current_waypoint;
      }) as never,
    );
    if (sent) this.stored = this.accumulated.slice();
  }

  /** Cancels the panel's goals and returns to `idle`, clearing the waypoints. */
  async cancel(): Promise<void> {
    const handles = Object.values(this.goals);
    this.goals = {};
    this.note = "";
    this.stored = [];
    this.accumulated = [];
    this.publishMarkers();
    this.enterIdle();
    await Promise.all(handles.map((h) => h?.cancel().catch(() => undefined)));
  }

  // ---- feedback -----------------------------------------------------------------------------------

  private onToPoseFeedback(f: NavigationFeedback): void {
    if (Number(this.loopText) > 0) {
      if (this.goalIndex === 0 && !this.loopCounterStop) {
        this.loopCount++;
        this.loopCounterStop = true;
      }
      if (this.goalIndex !== 0) this.loopCounterStop = false;
      this.feedback = [...navigationFeedbackRows(f), { label: "Waypoint", value: String(this.goalIndex + 1) }, { label: "Loop", value: String(this.loopCount) }];
    } else this.feedback = navigationFeedbackRows(f);
    this.emit();
  }

  private onThroughPosesFeedback(f: NavigationFeedback): void {
    this.feedback = navigationFeedbackRows(f, true);
    this.emit();
  }

  private onToPoseStatuses(statuses: GoalStatusEntry[]): void {
    const last = statuses[statuses.length - 1];
    if (!last) return;
    this.goalStatus = goalStatusText(last.status);
    // Waypoint following is over once the last waypoint of the last loop is reached.
    if (this.loopCount === Number(this.loopText) && this.goalIndex === this.stored.length - 1 && last.status === GoalStatus.SUCCEEDED) {
      this.stored = [];
      this.note = "";
      this.loopNo = "0";
      this.loopCount = 0;
      this.feedback = navigationFeedbackRows(null);
    }
    this.emit();
  }

  private onThroughPosesStatuses(statuses: GoalStatusEntry[]): void {
    const last = statuses[statuses.length - 1];
    if (!last) return;
    this.goalStatus = goalStatusText(last.status);
    if (last.status !== GoalStatus.EXECUTING) this.feedback = navigationFeedbackRows(null, true);
    this.emit();
  }

  private publishMarkers(): void {
    if (!this.markers) return;
    const [clear, markers] = waypointMarkers(this.accumulated);
    try {
      this.markers.publish(clear);
      this.markers.publish(markers);
    } catch {
      // The markers are a convenience; a closed session must not break the panel.
    }
  }

  /** Withdraws the clients, subscriptions and publisher. Goals keep running on the server. */
  close(): void {
    this.closed = true;
    clearTimeout(this.pollTimer);
    for (const u of this.unlisten) u();
    for (const s of this.subscriptions) s.close();
    this.toPose.close();
    this.throughPoses.close();
    this.followWaypoints.close();
    for (const m of this.managers) m.close();
    this.markers?.close();
    this.listeners.clear();
  }
}
