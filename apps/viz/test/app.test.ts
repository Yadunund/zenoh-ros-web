// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, test } from "vitest";
import { summarize } from "../src/buttons.js";
import { suitableTopics, hasTopic } from "../src/catalog.js";
import { ConfigError, configUrl, parseConfig, serializeConfig } from "../src/config.js";
import { DisplayList } from "../src/displays.js";
import { definitionUrl, loadDefinitions } from "../src/interfaces.js";
import { poseFromTransform } from "../src/nav2.js";
import type { ViewerApi } from "zenoh-ros-web/viz";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const CONFIGS = path.join(import.meta.dirname, "..", "public", "configs");

describe("configuration", () => {
  test("every shipped configuration parses", () => {
    for (const f of readdirSync(CONFIGS)) expect(() => parseConfig(JSON.parse(readFileSync(path.join(CONFIGS, f), "utf8")))).not.toThrow();
  });

  test("defaults are filled and colours become numbers", () => {
    const c = parseConfig({ router: "ws://x:1", displays: [{ type: "grid", options: { color: "#ff0000" } }] });
    expect(c.fixedFrame).toBe("map");
    expect(c.tools).toEqual(["pose-estimate", "goal-pose", "publish-point", "select", "measure"]);
    expect(c.displays[0]?.options?.["color"]).toBe(0xff0000);
  });

  test("colormaps and palettes: names pass, stops take hex colours, a lut is 1024 numbers", () => {
    const options = (o: Record<string, unknown>): Record<string, unknown> | undefined => parseConfig({ router: "ws://x:1", displays: [{ type: "map", options: o }] }).displays[0]?.options;
    expect(options({ scheme: "rerun-costmap", colormap: "turbo" })).toEqual({ scheme: "rerun-costmap", colormap: "turbo" });
    expect(options({ colormap: { stops: [{ t: 0, color: "#ff0000" }, { t: 1, color: [0, 0, 255] }] } })?.["colormap"]).toEqual({ stops: [{ t: 0, color: 0xff0000 }, { t: 1, color: [0, 0, 255] }] });
    const lut = options({ scheme: { lut: Array.from({ length: 1024 }, (_, i) => i & 255) } })?.["scheme"] as { lut: Uint8Array };
    expect(lut.lut).toBeInstanceOf(Uint8Array);
    expect(lut.lut[5]).toBe(5);
    expect(() => options({ scheme: { lut: [1, 2, 3] } })).toThrow(/options\.scheme\.lut must hold 1024 numbers/);
    expect(() => options({ colormap: { lut: Array(1024).fill(300) } })).toThrow(/from 0 to 255/);
    expect(() => options({ colormap: { nope: 1 } })).toThrow(/must be a name/);
  });

  test("errors name the field", () => {
    expect(() => parseConfig({})).toThrow(/config\.router/);
    expect(() => parseConfig({ router: "ws://x", tools: ["fly"] })).toThrow(/unknown tool/);
    expect(() => parseConfig({ router: "ws://x", buttons: [{ kind: "service", label: "a", type: "p/srv/S" }] })).toThrow(ConfigError);
    expect(() => parseConfig({ router: "ws://x", interfaces: ["nope"] })).toThrow(/interfaces\[0\]/);
  });

  test("panels of nav2_rviz_plugins and the two nav2 tools", () => {
    const c = parseConfig({ router: "ws://x", tools: ["nav2-goal", "costmap-cost"], panels: [{ type: "nav2", options: { baseFrame: "base_link" } }, { type: "docking", label: "Dock" }] });
    expect(c.tools).toEqual(["nav2-goal", "costmap-cost"]);
    expect(c.panels).toEqual([{ type: "nav2", options: { baseFrame: "base_link" } }, { type: "docking", label: "Dock" }]);
    expect(parseConfig(JSON.parse(JSON.stringify(serializeConfig(c))))).toEqual(c);
    expect(parseConfig({ router: "ws://x" }).panels).toEqual([]);
    expect(() => parseConfig({ router: "ws://x", panels: [{ type: "rviz" }] })).toThrow(/panels\[0\]\.type/);
  });

  test("the robot pose of Store initial_pose is the planar part of the TF lookup", () => {
    const t = { translation: { x: 1, y: 2, z: 0.1 }, rotation: { x: 0, y: 0, z: Math.sin(0.4), w: Math.cos(0.4) }, stamp: 0 };
    const p = poseFromTransform("map", t);
    expect(p).toMatchObject({ frameId: "map", x: 1, y: 2 });
    expect(p!.yaw).toBeCloseTo(0.8, 12);
    expect(poseFromTransform("map", null)).toBeNull();
  });

  test("nav2_msgs definitions come with the library and are not fetched", async () => {
    expect(await loadDefinitions(["nav2_msgs/action/NavigateToPose", "nav2_msgs/srv/ClearEntireCostmap"], "http://unused/")).toEqual({});
  });

  test("the view takes the control scheme and a followed frame", () => {
    const c = parseConfig({ router: "ws://x", view: { controls: "rviz", follow: { frame: "base_link" } } });
    expect(c.view.controls).toBe("rviz");
    expect(c.view.follow).toEqual({ frame: "base_link" });
    expect(parseConfig({ router: "ws://x", view: { follow: null } }).view.follow).toBeNull();
    expect(() => parseConfig({ router: "ws://x", view: { controls: "blender" } })).toThrow(/view\.controls/);
    expect(() => parseConfig({ router: "ws://x", view: { follow: "base_link" } })).toThrow(/view\.follow/);
    expect(() => parseConfig({ router: "ws://x", view: { follow: { frame: "" } } })).toThrow(/view\.follow/);
  });

  test("names and URLs", () => {
    expect(configUrl("nav2", "http://h/app/")).toBe("http://h/app/configs/nav2.json");
    expect(configUrl("/c/x.json", "http://h/app/")).toBe("http://h/c/x.json");
    expect(definitionUrl("nav2_msgs/action/Spin", "http://h/")).toBe("http://h/interfaces/nav2_msgs/action/Spin.action");
  });
});

describe("topic picker", () => {
  const topics = [
    { name: "/scan", types: ["sensor_msgs/msg/LaserScan"] },
    { name: "/map", types: ["nav_msgs/msg/OccupancyGrid"] },
    { name: "/a_scan", types: ["sensor_msgs/msg/LaserScan"] },
  ];
  test("lists the topics of the display's message type, sorted", () => {
    expect(suitableTopics("laser-scan", topics)).toEqual(["/a_scan", "/scan"]);
    expect(suitableTopics("grid", topics)).toEqual([]);
    expect(hasTopic("grid")).toBe(false);
    expect(hasTopic("map")).toBe(true);
  });
});

describe("button summaries", () => {
  test("scalars and nested objects, no arrays", () => {
    expect(summarize({ success: true, n: 3, d: 1.2345, xs: [1, 2], pose: { x: 1 } })).toBe("success true, n 3, d 1.23, pose {x 1}");
  });
});

describe("display list", () => {
  function fakeViewer() {
    const live = new Map<number, { type: string; options: Record<string, unknown> }>();
    let id = 0;
    const viewer = {
      addDisplay(type: string, options: Record<string, unknown> = {}) {
        const mine = ++id;
        live.set(mine, { type, options });
        return { id: mine, type, setTopic: (t: string | null) => void (live.get(mine)!.options["topic"] = t), setFrame() {}, setOptions() {}, remove: () => void live.delete(mine) };
      },
    } as unknown as ViewerApi;
    return { viewer, live };
  }

  test("toggling removes and recreates the display with its options and topic", () => {
    const { viewer, live } = fakeViewer();
    const list = new DisplayList(viewer, (t) => (t === "robot-model" ? { packageUrls: { p: "u" } } : {}), () => {});
    const e = list.add({ type: "laser-scan", options: { topic: "/scan" } });
    expect(live.size).toBe(1);
    list.setTopic(e.key, "/scan2");
    list.setEnabled(e.key, false);
    expect(live.size).toBe(0);
    list.setEnabled(e.key, true);
    expect([...live.values()][0]?.options["topic"]).toBe("/scan2");
    list.add({ type: "robot-model" });
    expect([...live.values()][1]?.options["packageUrls"]).toEqual({ p: "u" });
    list.remove(e.key);
    expect(live.size).toBe(1);
    expect(list.summary().map((s) => s.type)).toEqual(["robot-model"]);
  });
});
