// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// Saving and loading the configuration, and the import of RViz files: the export is the format the app loads,
// a file of either format becomes a configuration, and real `.rviz` files import to the displays they hold.

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { ToolEvent, ViewerApi } from "zenoh-ros-web/viz";
import { parseConfig, serializeConfig, type AppConfig } from "../src/config.js";
import { DisplayList } from "../src/displays.js";
import { applyRviz, isRvizFile, loadConfigText, parseRviz } from "../src/rviz.js";
import { describeToolEvent } from "../src/ui.js";

const HERE = import.meta.dirname;
const CONFIGS = path.join(HERE, "..", "public", "configs");
const FIXTURES = path.join(HERE, "fixtures", "rviz");
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), "utf8");

const lut = Array.from({ length: 1024 }, (_, i) => i & 255);

function sample(): AppConfig {
  return parseConfig({
    title: "Lab robot",
    router: "ws://127.0.0.1:7582",
    fixedFrame: "odom",
    frames: ["map", "odom"],
    view: { mode: "orbit", distance: 7.5, yaw: 0.4, pitch: 0.6, target: { x: 1, y: -2, z: 0.5 }, controls: "rviz", follow: { frame: "base_link" } },
    displays: [
      { type: "grid", options: { cells: 20, color: "#9a948c" } },
      { type: "laser-scan", label: "Scan", enabled: false, options: { topic: "/scan", decay: 2.5, maxPoints: 5000, colorBy: "intensity", colormap: { stops: [{ t: 0, color: "#000000" }, { t: 1, color: "#ff8000" }] } } },
      { type: "map", options: { topic: "/map", scheme: { lut } } },
    ],
    tools: ["goal-pose", "select", "measure"],
    buttons: [{ kind: "service", label: "Clear", service: "/clear", type: "std_srvs/srv/Empty" }],
    image: { topic: "/camera/image", placement: "center", fit: "stretch" },
    interfaces: ["nav2_msgs/action/Spin"],
    packageUrls: { robot_description: "share/robot_description" },
  });
}

describe("saving a configuration", () => {
  test("the exported object is the loaded format: it parses back to the same configuration, also through JSON text", () => {
    const config = sample();
    const json = serializeConfig(config);
    expect(parseConfig(json)).toEqual(config);
    expect(parseConfig(JSON.parse(JSON.stringify(json)))).toEqual(config);
    const displays = json["displays"] as { options: Record<string, unknown> }[];
    // Colours are written as "#rrggbb", tables as arrays of numbers.
    expect(displays[0]!.options["color"]).toBe("#9a948c");
    expect((displays[1]!.options["colormap"] as { stops: { color: string }[] }).stops[1]!.color).toBe("#ff8000");
    expect(Array.isArray((displays[2]!.options["scheme"] as { lut: unknown }).lut)).toBe(true);
  });

  test("every shipped configuration survives the round trip", () => {
    for (const f of readdirSync(CONFIGS)) {
      const config = parseConfig(JSON.parse(readFileSync(path.join(CONFIGS, f), "utf8")));
      expect(parseConfig(JSON.parse(JSON.stringify(serializeConfig(config))))).toEqual(config);
    }
  });

  test("a configuration read back from its own text is the one that was saved, through the loader the page uses", () => {
    const config = sample();
    const text = JSON.stringify(serializeConfig(config), null, 2);
    const loaded = loadConfigText("lab-robot.json", text, parseConfig({ router: "ws://other:1" }));
    expect(loaded.format).toBe("json");
    expect(loaded.warnings).toEqual([]);
    expect(loaded.config).toEqual(config);
  });
});

describe("loading a file", () => {
  test("the format follows the file name, and without one the first character", () => {
    expect(isRvizFile("view.rviz", "{}")).toBe(true);
    expect(isRvizFile("view.yaml", "{}")).toBe(true);
    expect(isRvizFile("robot.json", "Panels:")).toBe(false);
    expect(isRvizFile("dropped", '  {"router": "ws://x"}')).toBe(false);
    expect(isRvizFile("dropped", "Panels:\n  - Class: x")).toBe(true);
  });

  test("a file that is neither format is an error the page can show", () => {
    const base = parseConfig({ router: "ws://x:1" });
    expect(() => loadConfigText("x.json", "{ not json", base)).toThrow();
    expect(() => loadConfigText("x.json", '{"title": "no router"}', base)).toThrow(/config\.router/);
    expect(loadConfigText("x.rviz", "just: a map", base).warnings[0]).toMatch(/not an RViz configuration/);
  });

  test("an RViz file takes the fixed frame, view, displays and tools, and keeps the router and buttons of the configuration it replaces", () => {
    const base = sample();
    const loaded = loadConfigText("nav2_default_view.rviz", fixture("nav2_default_view.rviz"), base);
    expect(loaded.format).toBe("rviz");
    const c = loaded.config;
    expect(c.router).toBe(base.router);
    expect(c.buttons).toEqual(base.buttons);
    expect(c.interfaces).toEqual(base.interfaces);
    expect(c.packageUrls).toEqual(base.packageUrls);
    expect(c.fixedFrame).toBe("map");
    expect(c.frames).toEqual(["map", "odom"]);
    expect(c.view).toMatchObject({ mode: "topdown", scale: 54, controls: "rviz" });
    // The file has the Navigation 2 panel, so its Nav2 Goal tool hands goals to the panel.
    expect(c.tools).toEqual(["select", "measure", "pose-estimate", "publish-point", "nav2-goal"]);
    expect(c.panels).toEqual([
      { type: "nav2", label: "Navigation 2" },
      { type: "selector", label: "Selector" },
      { type: "docking", label: "Docking" },
    ]);
    expect(c.displays.length).toBeGreaterThan(15);
    expect(c.image).toEqual({ topic: "/intel_realsense_r200_depth/image_raw" });
    // What the app saves from it loads again.
    expect(parseConfig(JSON.parse(JSON.stringify(serializeConfig(c))))).toEqual(c);
  });

  test("a file with no tool of its own keeps the configuration's tools, and a file with no fixed frame keeps its frame", () => {
    const base = sample();
    const loaded = applyRviz({ fixedFrame: null, view: null, displays: [], images: [], tools: [], panels: [], nav2Tools: [], warnings: ["w"] }, base);
    expect(loaded.config.tools).toEqual(base.tools);
    expect(loaded.config.fixedFrame).toBe("odom");
    expect(loaded.config.view).toEqual(base.view);
    expect(loaded.config.image).toBeNull();
    expect(loaded.warnings).toEqual(["w"]);
  });

  test("a second image panel is reported", () => {
    const loaded = applyRviz({ fixedFrame: null, view: null, displays: [], images: [{ label: "A", topic: "/a", enabled: true }, { label: "B", topic: "/b", enabled: true }], tools: [], panels: [], nav2Tools: [], warnings: [] }, sample());
    expect(loaded.config.image).toEqual({ topic: "/a" });
    expect(loaded.warnings).toEqual([expect.stringMatching(/B: only one image panel/)]);
  });
});

describe("importing the RViz files of ROS packages", () => {
  test("rviz_common's default.rviz: a grid, the orbit view and the tools", () => {
    const r = parseRviz(fixture("rviz_default.rviz"));
    expect(r.fixedFrame).toBe("map");
    expect(r.displays).toEqual([{ type: "grid", label: "Grid", enabled: true, options: { cellSize: 1, cells: 10, color: 0xa0a0a4, alpha: 0.5, plane: "xy" } }]);
    expect(r.view).toEqual({ controls: "rviz", mode: "orbit", distance: 10, yaw: 0.785398, pitch: 0.785398, target: { x: 0, y: 0, z: 0 } });
    expect(r.tools).toEqual(expect.arrayContaining(["pose-estimate", "goal-pose", "publish-point", "select", "measure"]));
    expect(r.warnings).toEqual([]);
  });

  test("nav2_bringup's nav2_default_view.rviz: every display class maps, groups flatten and a disabled group disables its displays", () => {
    const r = parseRviz(fixture("nav2_default_view.rviz"));
    const types = r.displays.map((d) => d.type);
    expect(new Set(types)).toEqual(new Set(["grid", "robot-model", "tf", "laser-scan", "point-cloud", "map", "particle-cloud", "path", "polygon", "marker-array"]));
    expect(r.displays).toHaveLength(21);
    const by = (label: string): (typeof r.displays)[number][] => r.displays.filter((d) => d.label === label);

    const scan = by("LaserScan")[0]!;
    expect(scan.options).toEqual({ topic: "/scan", size: 3, alpha: 1, decay: 0, colorBy: "intensity" });

    const bumper = by("Bumper Hit")[0]!;
    expect(bumper.options).toMatchObject({ topic: "/mobile_base/sensors/bumper_pointcloud", sizeMetres: true, size: expect.closeTo(0.08, 6), colorBy: "auto" });

    const voxel = by("VoxelGrid");
    expect(voxel.map((d) => d.options["colorBy"])).toEqual(["flat", "rgb"]);
    expect(voxel[0]!.options["color"]).toBe(0x7d7d7d);

    const maps = by("Map");
    expect(maps[0]!.options).toEqual({ topic: "/map", scheme: "map", alpha: 1, layer: -1, updatesTopic: "/map_updates" });
    expect(by("Global Costmap")[0]!.options).toMatchObject({ scheme: "costmap", layer: 0, topic: "/global_costmap/costmap", updatesTopic: "/global_costmap/costmap_updates" });

    const tf = by("TF")[0]!;
    expect(tf.options["showNames"]).toBe(false);
    expect(tf.options["frames"]).toContain("base_link");
    expect(tf.options["frames"]).toHaveLength(14);

    expect(by("Amcl Particle Swarm")[0]).toMatchObject({ type: "particle-cloud", options: { topic: "/particle_cloud", shape: "arrow-flat", color: 0x00b400, minLength: expect.closeTo(0.02, 6), maxLength: expect.closeTo(0.3, 6) } });
    expect(by("Path")[0]!.options).toMatchObject({ topic: "/plan", color: 0xff0000, poses: "arrows", poseLength: expect.closeTo(0.3, 6) });
    expect(by("Local Plan")[0]!.options["poses"]).toBeUndefined();
    expect(by("Polygon").map((d) => d.enabled)).toEqual([false, true]);

    // The Realsense group is disabled, and so are the displays in it; so is the robot model.
    expect(by("RealsenseDepthImage")[0]!.enabled).toBe(false);
    expect(by("RobotModel")[0]!.enabled).toBe(false);
    expect(by("Trajectories")[0]!.enabled).toBe(false);
    expect(by("Global Costmap")[0]!.enabled).toBe(true);

    expect(r.images).toEqual([{ label: "RealsenseCamera", topic: "/intel_realsense_r200_depth/image_raw", enabled: false }]);
    expect(r.view).toEqual({ controls: "rviz", mode: "topdown", scale: 54, yaw: expect.closeTo(-0.0008, 4), target: { x: expect.closeTo(-5.41, 6), y: 0 } });
    expect(r.fixedFrame).toBe("map");
    // The one thing the file holds that has no counterpart.
    expect(r.warnings).toEqual(['Path: "Pose Color" is not supported']);
  });
});

describe("the tool card's report", () => {
  const select = (hits: unknown[], total = hits.length): ToolEvent => ({ tool: "select", mode: "click", frameId: "map", box: null, hits, total }) as ToolEvent;
  const hit = (displayType: string, details: unknown): unknown => ({ x: 1, y: 2, z: 0.5, distance: 3, displayId: 1, displayType, topic: "/t", frame: "map", details });

  test("one line per hit, by what was hit, and a count of the rest", () => {
    const text = describeToolEvent(
      select([
        hit("point-cloud", { kind: "point-cloud", index: 4, fields: { x: 1, y: 2, z: 0.5, intensity: 3.25 } }),
        hit("laser-scan", { kind: "laser-scan", index: 7, range: 2.5, angle: 0.1 }),
        hit("marker-array", { kind: "marker", ns: "robot", id: 3, markerType: 1 }),
        hit("map", { kind: "map", column: 5, row: 6, value: 100 }),
        hit("pose-array", { kind: "pose", index: 2, pose: { position: { x: 1, y: 2, z: 0.5 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }),
        hit("tf", { kind: "tf-frame", frame: "odom" }),
      ], 9),
    ).split("\n");
    expect(text).toEqual([
      "point-cloud /t  point 4  (1.00, 2.00, 0.50)  intensity 3.25",
      "laser-scan /t  beam 7  range 2.500 m",
      "marker-array /t  robot/3  (1.00, 2.00, 0.50)",
      "map /t  cell 5, 6  value 100",
      "pose-array /t  pose 2  (1.00, 2.00, 0.50)",
      "tf  frame odom",
      "and 3 more",
    ]);
    expect(describeToolEvent(select([]))).toBe("");
  });

  test("a measurement is its distance and points; clearing it is an empty report", () => {
    expect(describeToolEvent({ tool: "measure", frameId: "map", start: { x: 0, y: 0, z: 0 }, end: { x: 3, y: 4, z: 0 }, distance: 5 })).toBe("5.000 m  from (0.00, 0.00, 0.00) to (3.00, 4.00, 0.00)");
    expect(describeToolEvent({ tool: "measure", frameId: "map", start: null, end: null, distance: null })).toBe("");
    expect(describeToolEvent({ tool: "goal-pose", topic: "/goal_pose", frameId: "map", x: 0, y: 0, z: 0, yaw: 0, published: true })).toBe("");
  });
});

describe("display list", () => {
  test("clear removes every display from the viewer and from the list", () => {
    const live = new Set<number>();
    let id = 0;
    const viewer = {
      addDisplay: (type: string) => {
        const mine = ++id;
        live.add(mine);
        return { id: mine, type, setTopic() {}, setFrame() {}, setOptions() {}, remove: () => void live.delete(mine) };
      },
    } as unknown as ViewerApi;
    const list = new DisplayList(viewer, () => ({}), () => {});
    list.add({ type: "grid" });
    list.add({ type: "tf" });
    let changes = 0;
    list.onChange(() => changes++);
    list.clear();
    expect(live.size).toBe(0);
    expect(list.entries).toHaveLength(0);
    expect(changes).toBe(1);
  });
});
