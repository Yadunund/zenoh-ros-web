// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { Registry, STANDARD_DEFINITIONS, typeHash } from "../../src/cdr/index.js";
import {
  dockErrorName,
  dockStateName,
  goalStatusText,
  ManageCommand,
  NAV2_DEFINITIONS,
  navigationFeedbackRows,
  RouteGraph,
  routeGraphMarkers,
  waypointMarkers,
  waypointsFromYaml,
  waypointsToYaml,
  yawOf,
  quaternionOfYaw,
} from "../../src/nav2/index.js";
import { PARTICLE_CLOUD_DEFINITIONS } from "../../src/viz/index.js";

describe("the bundled Nav2 definitions", () => {
  const registry = new Registry();
  registry.addDefinitions(STANDARD_DEFINITIONS);
  registry.addDefinitions(NAV2_DEFINITIONS);
  const expected = JSON.parse(readFileSync(fileURLToPath(new URL("../fixtures/cdr/nav2-type-hashes.json", import.meta.url)), "utf8")) as Record<string, string>;

  test("every hash ROS recorded for nav2_msgs and the extras equals the computed one", () => {
    const bad: string[] = [];
    for (const [name, want] of Object.entries(expected)) {
      if (!registry.has(name)) {
        bad.push(`${name}: not registered`);
        continue;
      }
      const got = typeHash(registry, name);
      if (got !== want) bad.push(`${name}: ${got} != ${want}`);
    }
    expect(bad).toEqual([]);
    expect(Object.keys(expected).length).toBeGreaterThan(300);
  });

  test("the ParticleCloud display's own definitions and ManageCommand equal the bundled ones", () => {
    for (const [name, text] of Object.entries(PARTICLE_CLOUD_DEFINITIONS)) expect(NAV2_DEFINITIONS[name], name).toBe(text);
    const consts = Object.fromEntries(registry.message("nav2_msgs/srv/ManageLifecycleNodes_Request").constants.map((c) => [c.name, c.value]));
    expect(consts).toEqual(ManageCommand);
  });
});

describe("formatting", () => {
  test("goal status words and tones", () => {
    expect([2, 4, 5, 6, 0, 1, null].map((s) => goalStatusText(s).text)).toEqual(["active", "reached", "canceled", "aborted", "unknown", "inactive", "inactive"]);
    expect(goalStatusText(5).tone).toBe("warn");
  });

  test("an empty feedback shows zeros; NavigateToPose has no poses-remaining row", () => {
    expect(navigationFeedbackRows(null).map((r) => `${r.label}: ${r.value}`)).toEqual(["ETA: 0 s", "Distance remaining: 0.00 m", "Position error: 0.00 m", "Heading error: 0.00 rad", "Time taken: 0 s", "Recoveries: 0"]);
  });

  test("docking states and error codes", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(dockStateName)).toEqual(["none", "nav. to staging pose", "initial perception", "controlling", "wait for charge", "retry", "none"]);
    expect([0, 901, 902, 903, 904, 905, 906, 999, 1].map(dockErrorName)).toEqual(["none", "dock not in database", "dock not valid", "failed to stage", "failed to detect dock", "failed to control", "failed to charge", "unknown", "unknown"]);
  });
});

describe("waypoints", () => {
  const poses = [
    { frameId: "map", x: 1.5, y: -2, yaw: 0.5 },
    { frameId: "map", x: 0, y: 3, yaw: -2 },
  ];

  test("the YAML file round-trips", () => {
    const text = waypointsToYaml(poses);
    expect(text.split("\n").slice(0, 4)).toEqual(["waypoints:", "  waypoint0:", "    pose: [1.5, -2, 0]", `    orientation: [${Math.cos(0.25)}, 0, 0, ${Math.sin(0.25)}]`]);
    const back = waypointsFromYaml(text);
    expect(back.map((p) => [p.x, p.y])).toEqual([
      [1.5, -2],
      [0, 3],
    ]);
    expect(back[1]!.yaw).toBeCloseTo(-2, 12);
  });

  test("block sequences, as yaml-cpp writes them, and comments are read", () => {
    const text = "# saved\nwaypoints:\n  waypoint0:\n    pose:\n      - 1\n      - 2\n      - 0\n    orientation:\n    - 0\n    - 0\n    - 0\n    - 1\n";
    expect(waypointsFromYaml(text)).toEqual([{ frameId: "map", x: 1, y: 2, yaw: Math.PI }]);
    expect(() => waypointsFromYaml("other: 1\n")).toThrow(/waypoints/);
    expect(() => waypointsFromYaml("waypoints:\n  w:\n    pose: [1, 2]\n    orientation: [1, 0, 0, 0]\n")).toThrow(/pose/);
  });

  test("yaw and quaternion are inverse", () => {
    for (const yaw of [0, 1, -3, 3]) expect(yawOf(quaternionOfYaw(yaw))).toBeCloseTo(yaw, 12);
  });

  test("the markers: delete all, then an arrow, a sphere and a label per waypoint", () => {
    const [clear, array] = waypointMarkers(poses) as [{ markers: { action: number }[] }, { markers: { type: number; id: number; text?: string; pose: { position: { z: number } } }[] }];
    expect(clear.markers).toEqual([{ action: 3 }]);
    expect(array.markers.map((m) => [m.type, m.id])).toEqual([
      [0, 0],
      [2, 1],
      [9, 2],
      [0, 3],
      [2, 4],
      [9, 5],
    ]);
    expect(array.markers[2]!.text).toBe("wp_1");
    expect(array.markers[2]!.pose.position.z).toBe(0.2);
  });
});

const GRAPH = JSON.stringify({
  type: "FeatureCollection",
  features: [
    { type: "Feature", properties: { id: 0, frame: "map" }, geometry: { type: "Point", coordinates: [0, 0] } },
    { type: "Feature", properties: { id: 1, frame: "map", metadata: { name: "a" } }, geometry: { type: "Point", coordinates: [2, 0] } },
    { type: "Feature", properties: { id: 2, frame: "map" }, geometry: { type: "Point", coordinates: [2, 2] } },
    { type: "Feature", properties: { id: 10, startid: 0, endid: 1, cost: 1.5 }, geometry: { type: "MultiLineString", coordinates: [[[0, 0], [2, 0]]] } },
    { type: "Feature", properties: { id: 11, startid: 1, endid: 0 }, geometry: { type: "MultiLineString", coordinates: [[[2, 0], [0, 0]]] } },
    { type: "Feature", properties: { id: 12, startid: 1, endid: 2, overridable: true }, geometry: { type: "LineString", coordinates: [[2, 0], [2, 2]] } },
  ],
});

describe("RouteGraph", () => {
  test("reads nodes and edges of a GeoJSON graph and writes them back", () => {
    const g = RouteGraph.fromGeoJson(GRAPH);
    expect(g.nodes.map((n) => [n.id, n.x, n.y])).toEqual([
      [0, 0, 0],
      [1, 2, 0],
      [2, 2, 2],
    ]);
    expect(g.edges.map((e) => [e.id, e.start, e.end, e.cost, e.overridable])).toEqual([
      [10, 0, 1, 1.5, false],
      [11, 1, 0, 0, false],
      [12, 1, 2, 0, true],
    ]);
    expect(g.nextFreeId).toBe(13);
    const again = RouteGraph.fromGeoJson(g.toGeoJson());
    expect(again.nodes).toEqual(g.nodes);
    expect(again.edges).toEqual(g.edges);
    expect(JSON.parse(g.toGeoJson()).crs).toEqual({ type: "name", properties: { name: "urn:ogc:def:crs:EPSG::3857" } });
  });

  test("malformed graphs throw as the loader does", () => {
    const dup = JSON.parse(GRAPH);
    dup.features.push({ type: "Feature", properties: { id: 0 }, geometry: { type: "Point", coordinates: [1, 1] } });
    expect(() => RouteGraph.fromGeoJson(JSON.stringify(dup))).toThrow(/repeated/);
    const missing = JSON.parse(GRAPH);
    missing.features.push({ type: "Feature", properties: { id: 20, startid: 0, endid: 7 }, geometry: { type: "MultiLineString" } });
    expect(() => RouteGraph.fromGeoJson(JSON.stringify(missing))).toThrow(/end id 7/);
  });

  test("edits by id share one id counter; removing a node removes its edges", () => {
    const g = RouteGraph.fromGeoJson(GRAPH);
    expect(g.addNode(4, 4)).toBe(13);
    expect(g.addEdge(2, 13)).toBe(14);
    expect(g.addEdge(2, 99)).toBeNull();
    expect(g.moveNode(13, 5, 5)).toBe(true);
    expect(g.reconnectEdge(14, 13, 2)).toBe(true);
    expect(g.edge(14)).toMatchObject({ start: 13, end: 2 });
    expect(g.removeNode(1)).toBe(true);
    expect(g.edges.map((e) => e.id)).toEqual([14]);
    expect(g.removeEdge(14)).toBe(true);
    expect(g.removeNode(1)).toBe(false);
  });

  test("markers as nav2_route's toMsg: id labels, then the edge lines and the node spheres", () => {
    const m = routeGraphMarkers(RouteGraph.fromGeoJson(GRAPH)).markers as { ns: string; type: number; text?: string; points?: unknown[]; pose: { position: { x: number; y: number } } }[];
    expect(m.map((x) => x.ns)).toEqual(["route_graph_node_ids", "route_graph_edge_ids", "route_graph_node_ids", "route_graph_edge_ids", "route_graph_edge_ids", "route_graph_node_ids", "route_graph_edges", "route_graph_nodes"]);
    expect(m[1]).toMatchObject({ text: "10", pose: { position: { x: 1.07, y: -0.05 } } });
    expect(m[3]).toMatchObject({ text: "11", pose: { position: { x: 1.07, y: 0.05 } } });
    expect(m[6]!.points).toHaveLength(6);
    expect(m[7]!.points).toHaveLength(3);
  });
});
