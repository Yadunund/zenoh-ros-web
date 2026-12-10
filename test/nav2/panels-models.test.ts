// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { CostmapCostClient, DockingController, dockingControls, formatCosts, SelectorModel } from "../../src/nav2/index.js";
import { FakeNode, tick } from "./fake-node.js";

const params = (names: string[]) => () => ({ values: [{ type: 9, string_array_value: names }] });

describe("DockingController", () => {
  async function setup() {
    const node = new FakeNode();
    node.services.set("docking_server/get_parameters", params(["simple_charging_dock", "other_dock"]));
    const dock = new DockingController(node.asNode(), { now: () => 2500 });
    dock.start();
    await tick();
    return { node, dock };
  }

  test("controls of each state follow docking_panel.cpp", () => {
    expect(dockingControls("pre-initial")).toEqual({ dock: { label: "Dock robot", enabled: false }, undock: { label: "Undock robot", enabled: false }, fields: false });
    expect(dockingControls("docking").dock.label).toBe("Cancel docking");
    expect(dockingControls("docking").undock.enabled).toBe(false);
    expect(dockingControls("undocking")).toMatchObject({ dock: { enabled: false }, undock: { label: "Cancel undocking", enabled: true } });
  });

  test("enters idle once a server exists and lists Default and the dock plugins", async () => {
    const { dock } = await setup();
    expect(dock.state).toBe("idle");
    expect(dock.snapshot().dockTypes).toEqual(["Default", "simple_charging_dock", "other_dock"]);
  });

  test("docking by id needs an id; the goal carries the staging switch; a failed result shows the error", async () => {
    const { node, dock } = await setup();
    await dock.pressDock();
    expect(dock.snapshot().note).toBe("Dock id is empty.");
    expect(dock.state).toBe("idle");
    dock.setForm({ dockId: "home_dock", navigateToStaging: false });
    const run = dock.pressDock();
    await tick();
    expect(dock.state).toBe("docking");
    const g = node.action("dock_robot").last;
    expect(g.goal).toEqual({ use_dock_id: true, dock_id: "home_dock", navigate_to_staging_pose: false });
    node.feed("dock_robot/_action/feedback", { feedback: { state: 2, docking_time: { sec: 3, nanosec: 400_000_000 }, num_retries: 1 } });
    expect(dock.snapshot().feedback).toEqual([
      { label: "State", value: "initial perception" },
      { label: "Time taken", value: "3 s" },
      { label: "Retries", value: "1" },
    ]);
    g.finish(6, { success: false, error_code: 904 });
    await run;
    expect(dock.state).toBe("idle");
    expect(dock.snapshot().result).toBe("(failed to detect dock)");
  });

  test("docking by pose drops Default and sends the chosen type and a map pose; Cancel docking cancels", async () => {
    const { node, dock } = await setup();
    dock.setForm({ useDockId: false, pose: { x: "1.5", y: "-2", yaw: "0" } });
    const run = dock.pressDock();
    await tick();
    const g = node.action("dock_robot").last;
    expect(g.goal).toMatchObject({ use_dock_id: false, dock_type: "simple_charging_dock", navigate_to_staging_pose: true, dock_pose: { header: { frame_id: "map", stamp: { sec: 2, nanosec: 500_000_000 } }, pose: { position: { x: 1.5, y: -2, z: 0 } } } });
    expect(dock.snapshot().dockTypes).toEqual(["simple_charging_dock", "other_dock"]);
    await dock.pressDock();
    await run;
    expect(g.canceled).toBe(true);
    expect(dock.state).toBe("idle");
  });

  test("undocking sends the dock type; success clears the result", async () => {
    const { node, dock } = await setup();
    dock.setForm({ dockType: "other_dock" });
    const run = dock.pressUndock();
    await tick();
    expect(dock.state).toBe("undocking");
    const g = node.action("undock_robot").last;
    expect(g.goal).toEqual({ dock_type: "other_dock" });
    g.finish(4, { success: true, error_code: 0 });
    await run;
    expect(dock.snapshot().result).toBe("");
    node.action("undock_robot").statuses(4);
    expect(dock.snapshot().goalStatus.text).toBe("reached");
  });
});

describe("SelectorModel", () => {
  test("lists Default and each server's plugins, publishes a choice transient local and drops Default", async () => {
    const node = new FakeNode();
    node.services.set("controller_server/get_parameters", (req) => {
      const name = (req["names"] as string[])[0];
      return params(name === "controller_plugins" ? ["FollowPath", "Other"] : ["a"])();
    });
    node.services.set("planner_server/get_parameters", params(["GridBased"]));
    const model = new SelectorModel(node.asNode(), { retryMs: 5 });
    model.start();
    await tick();
    const list = model.list();
    expect(list.map((e) => e.spec.topic)).toEqual(["controller_selector", "planner_selector", "goal_checker_selector", "smoother_selector", "progress_checker_selector", "path_handler_selector"]);
    expect(list[0]!.choices).toEqual(["Default", "FollowPath", "Other"]);
    expect(list[3]!.choices).toEqual([]);
    expect(model.select("controller", "Other")).toBe("Other");
    expect(node.published.get("controller_selector")).toEqual([{ data: "Other" }]);
    expect(node.qos.get("controller_selector")).toMatchObject({ reliability: "reliable", durability: "transient_local", depth: 1 });
    expect(model.list()[0]!.choices).toEqual(["FollowPath", "Other"]);
    // Choosing Default publishes the first plugin.
    expect(model.select("planner", "Default")).toBe("GridBased");
    // The smoother server answers later; the model reads it then.
    node.services.set("smoother_server/get_parameters", params(["simple_smoother"]));
    await tick(30);
    expect(model.list()[3]!.choices).toEqual(["Default", "simple_smoother"]);
    model.close();
  });
});

describe("CostmapCostClient", () => {
  test("asks both costmaps for the point without the footprint; a costmap that does not answer is null", async () => {
    const node = new FakeNode();
    node.services.set("local_costmap/get_cost_local_costmap", () => ({ costs: Float32Array.of(0), success: true }));
    const client = new CostmapCostClient(node.asNode(), { timeoutMs: 10 });
    const c = await client.costs("map", 1.25, -0.5);
    expect(c).toEqual({ frameId: "map", x: 1.25, y: -0.5, local: 0, global: null, localOutside: false, globalOutside: false });
    expect(node.calls[0]!.request).toEqual({ use_footprint: false, poses: [{ header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" }, pose: { position: { x: 1.25, y: -0.5, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }] });
    expect(formatCosts(c)).toBe("(1.25, -0.50) in map: local costmap 0.0, global costmap no answer");
    node.services.set("global_costmap/get_cost_global_costmap", () => ({ costs: [254], success: true }));
    expect((await client.costs("map", 0, 0)).global).toBe(254);
    // A point outside a costmap: success false and the cost of no information.
    node.services.set("local_costmap/get_cost_local_costmap", () => ({ costs: [255], success: false }));
    const outside = await client.costs("map", 9, 9);
    expect([outside.local, outside.localOutside]).toEqual([255, true]);
    expect(formatCosts(outside)).toBe("(9.00, 9.00) in map: local costmap outside, global costmap 254.0");
  });
});
