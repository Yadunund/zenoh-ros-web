// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { checkLoops, Nav2Navigator, navigatorControls, type NavigatorState } from "../../src/nav2/index.js";
import { FakeNode, tick } from "./fake-node.js";

const ACTIVE = { success: true, message: "" };

function setup(active: boolean | null = true, opts: ConstructorParameters<typeof Nav2Navigator>[1] = {}) {
  const node = new FakeNode();
  const commands: number[] = [];
  if (active !== null) node.services.set("lifecycle_manager_nav2/is_active", () => ({ success: active, message: "" }));
  node.services.set("lifecycle_manager_nav2/manage_nodes", (req) => {
    commands.push(req["command"] as number);
    return { success: true };
  });
  const nav = new Nav2Navigator(node.asNode(), { now: () => 1000, ...opts });
  return { node, nav, commands };
}

async function started(active = true, opts: ConstructorParameters<typeof Nav2Navigator>[1] = {}) {
  const s = setup(active, opts);
  s.nav.start();
  await tick();
  return s;
}

describe("navigatorControls", () => {
  test("the button labels and states of each state follow nav2_panel.cpp", () => {
    const row = (s: NavigatorState) => {
      const c = navigatorControls(s);
      return [c.startReset.label, c.startReset.enabled, c.pauseResume.label, c.pauseResume.enabled, c.mode.label, c.mode.enabled, c.tab];
    };
    expect(row("pre-initial")).toEqual(["Startup", false, "Pause", false, "Waypoint Following / NavigateThroughPoses Mode", false, null]);
    expect(row("initial")).toEqual(["Startup", true, "Pause", false, "Waypoint Following / NavigateThroughPoses Mode", false, null]);
    expect(row("idle")).toEqual(["Reset", true, "Pause", true, "Waypoint Following / NavigateThroughPoses Mode", true, "nav-to-pose"]);
    expect(row("running")).toEqual(["Cancel", true, "Pause", false, "Waypoint Following / NavigateThroughPoses Mode", false, "nav-to-pose"]);
    expect(row("paused")).toEqual(["Reset", true, "Resume", true, "", false, null]);
    expect(row("accumulating")).toEqual(["Cancel Accumulation", true, "Start NavigateThroughPoses", true, "Start Waypoint Following", true, "waypoints"]);
    expect(row("waypoints")).toEqual(["Cancel", true, "Start NavigateThroughPoses", false, "Start Waypoint Following", false, "waypoints"]);
    expect(row("through-poses")).toEqual(["Cancel", true, "Start NavigateThroughPoses", false, "Start Waypoint Following", false, "waypoints"]);
    expect(row("waypoints-paused")).toEqual(["Cancel", true, "Start NavigateThroughPoses", false, "Start Waypoint Following", false, "waypoints"]);
    expect(navigatorControls("waypoints-paused").pauseWaypoints).toMatchObject({ label: "Resume WaypointFollowing", enabled: true });
    expect(navigatorControls("waypoints").pauseWaypoints).toMatchObject({ label: "Pause Waypoint Following", enabled: true });
    const acc = navigatorControls("accumulating");
    expect([acc.addPose, acc.removePose, acc.save, acc.load, acc.loops, acc.storeInitialPose, acc.navToPose]).toEqual([true, true, true, true, true, true, false]);
    expect(navigatorControls("idle").navToPose).toBe(true);
    expect(navigatorControls("waypoints-paused").save).toBe(true);
  });

  test("checkLoops: empty is 0, signs, letters and spaces are invalid, values beyond int32 are clamped", () => {
    expect(checkLoops("")).toEqual({ valid: true, value: 0, text: "0", note: null });
    expect(checkLoops("3")).toEqual({ valid: true, value: 3, text: "3", note: null });
    for (const bad of ["-1", "2a", "1 2", "1.5"]) expect(checkLoops(bad).valid, bad).toBe(false);
    expect(checkLoops("99999999999")).toMatchObject({ valid: true, value: 2147483647, text: "2147483647" });
  });
});

describe("Nav2Navigator", () => {
  test("waits for the lifecycle manager, then enters idle when the nodes are active and initial when they are not", async () => {
    const s = setup(null);
    const states: string[] = [];
    s.nav.onChange((v) => states.push(v.state));
    s.nav.start();
    await tick(10);
    expect(s.nav.state).toBe("pre-initial");
    expect(s.nav.snapshot().navigation).toBe("unknown");
    s.node.services.set("lifecycle_manager_nav2/is_active", () => ACTIVE);
    await tick(1100);
    expect(s.nav.state).toBe("idle");
    expect(s.nav.snapshot().navigation).toBe("active");
    s.nav.close();

    const off = await started(false);
    expect(off.nav.state).toBe("initial");
    expect(off.nav.snapshot().navigation).toBe("inactive");
  });

  test("Startup, Pause, Resume and Reset call the lifecycle manager's commands", async () => {
    const { nav, commands } = await started(false);
    await nav.pressStartReset();
    expect(nav.state).toBe("idle");
    expect(nav.snapshot().navigation).toBe("active");
    await nav.pressPauseResume();
    expect(nav.state).toBe("paused");
    await nav.pressPauseResume();
    expect(nav.state).toBe("idle");
    await nav.pressStartReset();
    expect(nav.state).toBe("initial");
    expect(nav.snapshot().navigation).toBe("inactive");
    expect(commands).toEqual([0, 1, 2, 3]);
  });

  test("a goal from the goal tool outside waypoint mode is a NavigateToPose goal; the panel runs until the goal ends", async () => {
    const { node, nav } = await started();
    await nav.addGoal({ frameId: "map", x: 1, y: 2, yaw: Math.PI / 2 });
    const toPose = node.action("navigate_to_pose");
    expect(toPose.last.goal).toEqual({
      pose: { header: { stamp: { sec: 1, nanosec: 0 }, frame_id: "map" }, pose: { position: { x: 1, y: 2, z: 0 }, orientation: { x: 0, y: 0, z: expect.closeTo(Math.SQRT1_2, 12), w: expect.closeTo(Math.SQRT1_2, 12) } } },
      behavior_tree: "",
    });
    expect(nav.state).toBe("running");
    expect(nav.snapshot().controls.startReset.label).toBe("Cancel");
    toPose.statuses(2);
    expect(nav.snapshot().goalStatus).toEqual({ text: "active", tone: "ok" });
    toPose.last.finish(4, {});
    await tick();
    expect(nav.state).toBe("idle");
    toPose.statuses(4);
    expect(nav.snapshot().goalStatus.text).toBe("reached");
  });

  test("the typed NavigateToPose goal carries the behaviour tree; Cancel cancels it", async () => {
    const { node, nav } = await started();
    nav.setBehaviorTree("/bt.xml");
    nav.setNavToPose({ x: 3, y: -1, yaw: 0, frameId: "odom" });
    await nav.sendNavToPose();
    const g = node.action("navigate_to_pose").last;
    expect(g.goal["behavior_tree"]).toBe("/bt.xml");
    expect((g.goal["pose"] as { header: { frame_id: string } }).header.frame_id).toBe("odom");
    await nav.pressStartReset();
    expect(g.canceled).toBe(true);
    expect(nav.state).toBe("idle");
  });

  test("waypoint mode: goals accumulate, markers follow, and Start Waypoint Following sends FollowWaypoints with the loop count", async () => {
    const { node, nav } = await started();
    await nav.pressMode();
    expect(nav.state).toBe("accumulating");
    await nav.addGoal({ frameId: "map", x: 1, y: 0, yaw: 0 });
    await nav.addGoal({ frameId: "map", x: 2, y: 1, yaw: 1 });
    expect(nav.snapshot().poses).toHaveLength(2);
    expect(node.action("navigate_to_pose").goals).toHaveLength(0);
    const markers = node.published.get("waypoints") as { markers: { action?: number; text?: string }[] }[];
    expect(markers.at(-2)).toEqual({ markers: [{ action: 3 }] });
    expect(markers.at(-1)!.markers.map((m) => m.text).filter(Boolean)).toEqual(["wp_1", "wp_2"]);
    expect(node.qos.get("waypoints")).toMatchObject({ durability: "transient_local" });

    nav.setLoops("2");
    // A loop count disables NavigateThroughPoses, which does not loop.
    expect(nav.snapshot().controls.pauseResume.enabled).toBe(false);
    await nav.pressMode();
    expect(nav.state).toBe("waypoints");
    const fw = node.action("follow_waypoints").last;
    expect(fw.goal["goal_index"]).toBe(0);
    expect(fw.goal["number_of_loops"]).toBe(2);
    expect((fw.goal["poses"] as unknown[]).length).toBe(2);
    fw.finish(4, {});
    await tick();
    expect(nav.state).toBe("idle");
    expect(nav.snapshot().poses).toEqual([]);
  });

  test("an invalid loop count disables Start Waypoint Following until it is fixed", async () => {
    const { nav } = await started();
    await nav.pressMode();
    nav.addPose();
    nav.setLoops("x");
    expect(nav.snapshot().controls.mode.enabled).toBe(false);
    expect(nav.snapshot().note).toMatch(/valid value for the loop/);
    nav.setLoops("1");
    expect(nav.snapshot().controls.mode.enabled).toBe(true);
    expect(nav.snapshot().note).toBe("");
  });

  test("starting with no waypoints returns to idle with the panel's note", async () => {
    const { nav } = await started();
    await nav.pressMode();
    await nav.pressMode();
    expect(nav.state).toBe("idle");
    expect(nav.snapshot().note).toBe("Note: Uh oh! Someone forgot to select the waypoints");
  });

  test("pausing waypoint following cancels the goal and resuming sends it again from the waypoint reached", async () => {
    const { node, nav } = await started();
    await nav.pressMode();
    for (let i = 0; i < 3; i++) await nav.addGoal({ frameId: "map", x: i, y: 0, yaw: 0 });
    await nav.pressMode();
    const first = node.action("follow_waypoints").last;
    first.onFeedback?.({ current_waypoint: 1 });
    await nav.pressPauseWaypoints();
    expect(nav.state).toBe("waypoints-paused");
    expect(first.canceled).toBe(true);
    expect(nav.snapshot().note).toBe("Note: Navigation is paused.");
    // A goal from the tool is refused while the waypoints are kept.
    await nav.addGoal({ frameId: "map", x: 9, y: 9, yaw: 0 });
    expect(nav.snapshot().note).toBe("Note: Cannot set goal in pause state");
    await nav.pressPauseWaypoints();
    expect(nav.state).toBe("waypoints");
    const second = node.action("follow_waypoints").last;
    expect(second).not.toBe(first);
    expect(second.goal["goal_index"]).toBe(1);
    expect((second.goal["poses"] as unknown[]).length).toBe(3);
    await nav.pressStartReset();
    expect(second.canceled).toBe(true);
    expect(nav.state).toBe("idle");
  });

  test("Store initial_pose puts the robot's pose first and starts at the second waypoint", async () => {
    const { node, nav } = await started(true, { robotPose: async (frame) => ({ frameId: frame, x: -1, y: -2, yaw: 0.5 }) });
    await nav.pressMode();
    await nav.addGoal({ frameId: "map", x: 1, y: 0, yaw: 0 });
    nav.setStoreInitialPose(true);
    await nav.pressMode();
    const g = node.action("follow_waypoints").last;
    expect(g.goal["goal_index"]).toBe(1);
    const poses = g.goal["poses"] as { pose: { position: { x: number } } }[];
    expect(poses.map((p) => p.pose.position.x)).toEqual([-1, 1]);
  });

  test("NavigateThroughPoses sends the accumulated poses and shows its feedback with the poses remaining", async () => {
    const { node, nav } = await started();
    await nav.pressMode();
    await nav.addGoal({ frameId: "map", x: 1, y: 0, yaw: 0 });
    await nav.addGoal({ frameId: "map", x: 2, y: 0, yaw: 0 });
    await nav.pressPauseResume();
    expect(nav.state).toBe("through-poses");
    const g = node.action("navigate_through_poses").last;
    const goals = (g.goal["poses"] as { goals: unknown[] }).goals;
    expect(goals).toHaveLength(2);
    node.feed("navigate_through_poses/_action/feedback", {
      feedback: { distance_remaining: 3.14159, estimated_time_remaining: { sec: 12, nanosec: 600_000_000 }, navigation_time: { sec: 4, nanosec: 0 }, number_of_recoveries: 1, number_of_poses_remaining: 2, position_tracking_error: 0.123, heading_tracking_error: 0.5 },
    });
    expect(nav.snapshot().feedback).toEqual([
      { label: "Poses remaining", value: "2" },
      { label: "ETA", value: "13 s" },
      { label: "Distance remaining", value: "3.14 m" },
      { label: "Position error", value: "0.12 m" },
      { label: "Heading error", value: "0.50 rad" },
      { label: "Time taken", value: "4 s" },
      { label: "Recoveries", value: "1" },
    ]);
    node.action("navigate_through_poses").statuses(2, 6);
    expect(nav.snapshot().goalStatus).toEqual({ text: "aborted", tone: "error" });
    expect(nav.snapshot().feedback[0]).toEqual({ label: "Poses remaining", value: "0" });
  });

  test("NavigateToPose feedback while waypoints loop adds the waypoint and the loop", async () => {
    const { node, nav } = await started();
    await nav.pressMode();
    await nav.addGoal({ frameId: "map", x: 1, y: 0, yaw: 0 });
    await nav.addGoal({ frameId: "map", x: 2, y: 0, yaw: 0 });
    nav.setLoops("1");
    await nav.pressMode();
    const fw = node.action("follow_waypoints").last;
    const fb = { feedback: { distance_remaining: 1, estimated_time_remaining: { sec: 1, nanosec: 0 }, navigation_time: { sec: 0, nanosec: 0 }, number_of_recoveries: 0 } };
    fw.onFeedback?.({ current_waypoint: 1 });
    node.feed("navigate_to_pose/_action/feedback", fb);
    expect(nav.snapshot().feedback.slice(-2)).toEqual([
      { label: "Waypoint", value: "2" },
      { label: "Loop", value: "0" },
    ]);
    // Back at the first waypoint: one loop done.
    fw.onFeedback?.({ current_waypoint: 0 });
    node.feed("navigate_to_pose/_action/feedback", fb);
    expect(nav.snapshot().loopCount).toBe(1);
    expect(nav.snapshot().feedback.at(-1)).toEqual({ label: "Loop", value: "1" });
  });

  test("an action server that is not there leaves a note and the panel idle", async () => {
    const { node, nav } = await started(true, { serverTimeoutMs: 1 });
    node.action("navigate_to_pose").ready = false;
    await nav.addGoal({ frameId: "map", x: 1, y: 0, yaw: 0 });
    expect(nav.state).toBe("idle");
    expect(nav.snapshot().note).toMatch(/navigate_to_pose action server is not available/);
  });

  test("Cancel Accumulation leaves waypoint mode and clears the poses", async () => {
    const { node, nav } = await started();
    await nav.pressMode();
    await nav.addGoal({ frameId: "map", x: 1, y: 0, yaw: 0 });
    await nav.pressStartReset();
    expect(nav.state).toBe("idle");
    expect(nav.snapshot().poses).toEqual([]);
    expect((node.published.get("waypoints") as { markers: unknown[] }[]).at(-1)).toEqual({ markers: [] });
  });
});
