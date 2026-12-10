// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// What `Viewer.pick` and `Viewer.pickBox` report for each display type, and the select and measure tools
// built on them. The viewer looks straight down at the origin with 50 pixels to the metre, +x to the right,
// on a 200 x 100 canvas, so the pixel of a point (x, y) is (100 + 50 x, 50 - 50 y).

import { Scene } from "three";
import { describe, expect, test } from "vitest";
import { MapDisplay, MarkerDisplay, MarkerType, TfDisplay, TopicDisplay, Viewer, type MeasureToolEvent, type PickHit, type SelectToolEvent, type ToolEvent, type ViewInput } from "../../src/viz/index.js";

const Q = { x: 0, y: 0, z: 0, w: 1 };
const px = (x: number, y: number): [number, number] => [100 + 50 * x, 50 - 50 * y];

function viewer(onToolEvent?: (e: ToolEvent) => void): Viewer {
  const renderer = { render() {}, setSize() {}, setPixelRatio() {}, dispose() {} };
  return new Viewer({
    renderer,
    scene: new Scene(),
    width: 200,
    height: 100,
    view: { mode: "topdown", scale: 50, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } },
    scheduler: { request: () => 1, cancel() {} },
    fixedFrame: "map",
    ...(onToolEvent ? { onToolEvent } : {}),
  });
}

function topic(v: Viewer, type: string, options: Record<string, unknown> = {}): TopicDisplay {
  const d = v.host.registry.create(type, options) as TopicDisplay;
  v.add(d);
  return d;
}

const down = (x: number, y: number): ViewInput => ({ type: "pointerdown", x, y, button: 0, buttons: 1, shift: false, ctrl: false });
const up = (x: number, y: number): ViewInput => ({ type: "pointerup", x, y, button: 0, buttons: 0, shift: false, ctrl: false });
const move = (x: number, y: number): ViewInput => ({ type: "pointermove", x, y, button: 0, buttons: 1, shift: false, ctrl: false });
const escape: ViewInput = { type: "keydown", code: "Escape", shift: false, ctrl: false, alt: false, meta: false };

function click(v: Viewer, x: number, y: number): void {
  v.input(down(x, y));
  v.input(up(x, y));
}

function marker(id: number, ns: string, x: number, type: number = MarkerType.CUBE): unknown {
  return {
    header: { frame_id: "map", stamp: { sec: 0, nanosec: 0 } },
    ns,
    id,
    type,
    action: 0,
    pose: { position: { x, y: 0, z: 0 }, orientation: Q },
    scale: { x: 0.5, y: 0.5, z: 0.5 },
    color: { r: 1, g: 0, b: 0, a: 1 },
    lifetime: { sec: 0, nanosec: 0 },
    frame_locked: false,
    points: [],
    colors: [],
    text: "",
    mesh_resource: "",
    mesh_file: { filename: "", data: new Uint8Array(0) },
    mesh_use_embedded_materials: false,
  };
}

function cloud(pts: number[][]): unknown {
  const f = new Float32Array(pts.flat());
  return {
    header: { stamp: { sec: 5, nanosec: 0 }, frame_id: "map" },
    height: 1,
    width: pts.length,
    fields: [
      { name: "x", offset: 0, datatype: 7, count: 1 },
      { name: "y", offset: 4, datatype: 7, count: 1 },
      { name: "z", offset: 8, datatype: 7, count: 1 },
      { name: "intensity", offset: 12, datatype: 7, count: 1 },
    ],
    is_bigendian: false,
    point_step: 16,
    row_step: 16 * pts.length,
    data: new Uint8Array(f.buffer),
    is_dense: true,
  };
}

function scan(ranges: number[]): unknown {
  return {
    header: { stamp: { sec: 5, nanosec: 0 }, frame_id: "map" },
    angle_min: 0,
    angle_max: Math.PI / 2,
    angle_increment: Math.PI / 2,
    time_increment: 0,
    scan_time: 0,
    range_min: 0.1,
    range_max: 30,
    ranges: Float32Array.from(ranges),
    intensities: Float32Array.from(ranges.map((r) => r * 10)),
  };
}

const pose = (x: number, y: number): unknown => ({ position: { x, y, z: 0 }, orientation: Q });

describe("Viewer.pick reports what was hit", () => {
  test("a marker: namespace, id and type, with the display it belongs to", async () => {
    const v = viewer();
    const d = new MarkerDisplay("marker-array", {});
    const handle = v.add(d);
    d.feedArray({ markers: [marker(3, "robot", 1), marker(4, "goal", -1, MarkerType.SPHERE)] } as never);
    await v.renderNow();
    const hit = v.pick(...px(1, 0)) as PickHit;
    expect(hit).toMatchObject({ displayId: handle.id, displayType: "marker-array", topic: null, frame: "map", details: { kind: "marker", ns: "robot", id: 3, markerType: MarkerType.CUBE } });
    expect(hit.x).toBeCloseTo(1, 1);
    expect(hit.z).toBeCloseTo(0.25, 1);
    expect(hit.distance).toBeGreaterThan(0);
    expect((v.pick(...px(-1, 0)) as PickHit).details).toEqual({ kind: "marker", ns: "goal", id: 4, markerType: MarkerType.SPHERE });
    expect(v.pick(...px(0, 0.8))).toBeNull();
  });

  test("a map: the cell and its value", async () => {
    const v = viewer();
    const d = new MapDisplay({ topic: null });
    v.add(d);
    const data = Int8Array.from([0, 10, 20, 30, 40, 50, 100, -1]);
    d.feed({ header: { frame_id: "map", stamp: { sec: 0, nanosec: 0 } }, info: { width: 4, height: 2, resolution: 0.5, origin: { position: { x: 0, y: 0, z: 0 }, orientation: Q } }, data } as never);
    await v.renderNow();
    // Cell column 2, row 1 spans x 1 to 1.5, y 0.5 to 1; column 3, row 1 holds -1.
    expect((v.pick(...px(1.25, 0.75)) as PickHit).details).toEqual({ kind: "map", column: 2, row: 1, value: 100 });
    expect((v.pick(...px(1.75, 0.75)) as PickHit).details).toEqual({ kind: "map", column: 3, row: 1, value: -1 });
    expect((v.pick(...px(0.25, 0.25)) as PickHit).details).toEqual({ kind: "map", column: 0, row: 0, value: 0 });
  });

  test("a point cloud: the index of the point and its fields, from the received buffer", async () => {
    const v = viewer();
    const d = topic(v, "point-cloud", { topic: "/cloud", colorBy: "intensity" });
    d.feed(cloud([[0, 0.5, 0, 1], [1, 0, 0, 2], [-1, 0, 0, 3]]));
    await v.renderNow();
    const hit = v.pick(...px(1, 0)) as PickHit;
    expect(hit).toMatchObject({ displayType: "point-cloud", topic: "/cloud", frame: "map", details: { kind: "point-cloud", index: 1, fields: { x: 1, y: 0, z: 0, intensity: 2 } } });
    expect(hit.x).toBeCloseTo(1, 6);
    expect((v.pick(...px(-1, 0)) as PickHit).details).toMatchObject({ index: 2 });
    expect(v.pick(...px(1.8, -0.8))).toBeNull();
  });

  test("a laser scan: the beam and its range", async () => {
    const v = viewer();
    const d = topic(v, "laser-scan", { topic: "/scan" });
    d.feed(scan([1, 0.5]));
    await v.renderNow();
    // Beam 0 points along +x at 1 m, beam 1 along +y at 0.5 m.
    expect((v.pick(...px(1, 0)) as PickHit).details).toEqual({ kind: "laser-scan", index: 0, range: 1, angle: 0, intensity: 10 });
    const hit = v.pick(...px(0, 0.5)) as PickHit;
    expect(hit.details).toEqual({ kind: "laser-scan", index: 1, range: 0.5, angle: Math.PI / 2, intensity: 5 });
    expect(hit.y).toBeCloseTo(0.5, 6);
  });

  test("a laser scan under a decay reports the beam of the scan it came from", async () => {
    const v = viewer();
    const d = topic(v, "laser-scan", { topic: "/scan", decay: 5 });
    d.feed(scan([1, 0.5]));
    await v.renderNow();
    expect((v.pick(...px(0, 0.5)) as PickHit).details).toMatchObject({ kind: "laser-scan", index: 1, range: 0.5 });
  });

  test("a pose, a pose of an array, and an odometry pose: the pose in the display's frame", async () => {
    const v = viewer();
    const single = topic(v, "pose", { topic: "/goal" });
    single.feed({ header: { frame_id: "map", stamp: { sec: 0, nanosec: 0 } }, pose: pose(1, 0) });
    const array = topic(v, "pose-array", { topic: "/particles" });
    array.feed({ header: { frame_id: "map", stamp: { sec: 0, nanosec: 0 } }, poses: [pose(-1.5, 0.5), pose(-1.5, -0.5)] });
    await v.renderNow();
    const hit = v.pick(...px(1.3, 0)) as PickHit;
    expect(hit).toMatchObject({ displayType: "pose", topic: "/goal", details: { kind: "pose", index: 0, pose: { position: { x: 1, y: 0, z: 0 }, orientation: Q } } });
    const second = v.pick(...px(-1.3, -0.5)) as PickHit;
    expect(second).toMatchObject({ displayType: "pose-array", details: { kind: "pose", index: 1, pose: { position: { x: -1.5, y: -0.5, z: 0 } } } });
  });

  test("a TF frame: its name", async () => {
    const v = viewer();
    const d = new TfDisplay({ showNames: false, showLinks: false });
    v.add(d);
    v.tf.setTransform("map", "odom", 0, { x: 1, y: 0, z: 0 }, Q, true);
    v.tf.setTransform("odom", "base_link", 0, { x: -2, y: 0, z: 0 }, Q, true);
    await v.renderNow();
    expect((v.pick(...px(1.15, 0)) as PickHit).details).toEqual({ kind: "tf-frame", frame: "odom" });
    expect((v.pick(...px(-0.85, 0)) as PickHit).details).toEqual({ kind: "tf-frame", frame: "base_link" });
  });

  test("the nearest hit along the ray wins between meshes and points", async () => {
    const v = viewer();
    const m = new MarkerDisplay("marker-array", {});
    v.add(m);
    m.feedArray({ markers: [marker(1, "box", 0)] } as never);
    const d = topic(v, "point-cloud", { topic: "/cloud" });
    // The point is above the cube's top face (z = 0.25), closer to the camera.
    d.feed(cloud([[0, 0, 1, 0]]));
    await v.renderNow();
    expect((v.pick(...px(0, 0)) as PickHit).details).toMatchObject({ kind: "point-cloud" });
  });
});

describe("Viewer.pickBox", () => {
  test("collects the points in the box across displays, with the total beyond the limit", async () => {
    const v = viewer();
    const d = topic(v, "point-cloud", { topic: "/cloud", colorBy: "intensity" });
    d.feed(cloud([[0, 0, 0, 1], [1, 0, 0, 2], [-1, 0, 0, 3], [1.5, 1.5, 0, 4]]));
    const m = new MarkerDisplay("marker-array", {});
    v.add(m);
    m.feedArray({ markers: [marker(9, "box", 1.5, MarkerType.CUBE)] } as never);
    await v.renderNow();
    // The box covers x from -1.2 to 1.2 and y from -0.5 to 0.5.
    const [x0, y0] = px(-1.2, 0.5);
    const [x1, y1] = px(1.2, -0.5);
    const r = v.pickBox(x0, y0, x1, y1, 2);
    expect(r.total).toBe(3);
    expect(r.hits).toHaveLength(2);
    expect(r.hits.every((h) => h.details?.kind === "point-cloud")).toBe(true);
    const all = v.pickBox(x0, y0, x1, y1);
    expect(all.hits.map((h) => (h.details as { index: number }).index).sort()).toEqual([0, 1, 2]);
    // A box over the cube finds the marker.
    const [a0, b0] = px(1.2, 0.4);
    const [a1, b1] = px(1.8, -0.4);
    const cube = v.pickBox(a0, b0, a1, b1);
    expect(cube.hits.map((h) => h.details)).toEqual([{ kind: "marker", ns: "box", id: 9, markerType: MarkerType.CUBE }]);
    expect(v.pickBox(0, 0, 10, 10).total).toBe(0);
  });
});

describe("the select tool", () => {
  function rig(): { v: Viewer; events: ToolEvent[]; selects: SelectToolEvent[] } {
    const events: ToolEvent[] = [];
    const v = viewer((e) => events.push(e));
    const d = topic(v, "point-cloud", { topic: "/cloud", colorBy: "intensity" });
    d.feed(cloud([[0, 0, 0, 1], [1, 0, 0, 2], [-1, 0, 0, 3]]));
    v.setTool({ type: "select" });
    return { v, events, selects: events as SelectToolEvent[] };
  }

  test("a click reports the hit and highlights it; a click on nothing and Escape clear", async () => {
    const { v, events, selects } = rig();
    await v.renderNow();
    click(v, ...px(1, 0));
    expect(events).toHaveLength(1);
    expect(selects[0]).toMatchObject({ tool: "select", mode: "click", frameId: "map", box: null, total: 1 });
    expect(selects[0]!.hits[0]!.details).toMatchObject({ kind: "point-cloud", index: 1 });
    const ring = v.host.parent.children.find((c) => c.userData["pickable"] === false && (c as { isPoints?: boolean }).isPoints)!;
    expect((ring as unknown as { geometry: { drawRange: { count: number } } }).geometry.drawRange.count).toBe(1);
    click(v, ...px(1.8, -0.8));
    expect(selects[1]).toMatchObject({ mode: "click", hits: [], total: 0 });
    expect((ring as unknown as { geometry: { drawRange: { count: number } } }).geometry.drawRange.count).toBe(0);
    click(v, ...px(-1, 0));
    v.input(escape);
    expect(selects[3]).toMatchObject({ mode: "clear", hits: [], total: 0 });
    expect((ring as unknown as { geometry: { drawRange: { count: number } } }).geometry.drawRange.count).toBe(0);
    // Nothing selected: Escape is not consumed and produces no event.
    v.input(escape);
    expect(events).toHaveLength(4);
  });

  test("a drag selects the box, shows the rectangle meanwhile, and the hits are capped by maxHits", async () => {
    const { v, selects } = rig();
    v.setTool({ type: "select", maxHits: 2 });
    await v.renderNow();
    const [x0, y0] = px(-1.4, 0.3);
    const [x1, y1] = px(1.4, -0.3);
    v.input(down(x0, y0));
    v.input(move(x1, y1));
    const rect = v.host.parent.children.find((c) => (c as { isLineLoop?: boolean }).isLineLoop)!;
    expect(rect.visible).toBe(true);
    v.input(up(x1, y1));
    expect(rect.visible).toBe(false);
    expect(selects).toHaveLength(1);
    expect(selects[0]).toMatchObject({ mode: "box", total: 3, box: { x0, y0, x1, y1 } });
    expect(selects[0]!.hits).toHaveLength(2);
  });

  test("the left button is the tool's; other buttons and shift pass to the camera; changing the tool removes the highlight", () => {
    const { v, events } = rig();
    const before = JSON.stringify(v.getView());
    v.input({ ...down(10, 10), button: 2 } as ViewInput);
    v.input({ ...down(10, 10), shift: true } as ViewInput);
    expect(events).toHaveLength(0);
    click(v, ...px(1, 0));
    expect(JSON.stringify(v.getView())).toBe(before);
    v.setTool(null);
    expect(v.host.parent.children.some((c) => c.userData["pickable"] === false)).toBe(false);
    v.input(escape);
    expect(events).toHaveLength(1);
  });

  test("the overlay is not itself pickable", async () => {
    const { v } = rig();
    await v.renderNow();
    click(v, ...px(1, 0));
    expect((v.pick(...px(1, 0)) as PickHit).details).toMatchObject({ kind: "point-cloud" });
    expect(v.pick(...px(1.8, -0.8))).toBeNull();
  });
});

describe("the measure tool", () => {
  test("two clicks give the distance between the points and the points; a third starts over; Escape clears", async () => {
    const events: ToolEvent[] = [];
    const v = viewer((e) => events.push(e));
    v.setTool({ type: "measure" });
    await v.renderNow();
    // On the ground plane: (0, 0) and (1.5, 0.8).
    click(v, ...px(0, 0));
    expect(events).toHaveLength(0);
    click(v, ...px(1.5, 0.8));
    expect(events).toHaveLength(1);
    const e = events[0] as MeasureToolEvent;
    expect(e.tool).toBe("measure");
    expect(e.frameId).toBe("map");
    expect(e.start).toMatchObject({ x: expect.closeTo(0, 6), y: expect.closeTo(0, 6), z: 0 });
    expect(e.end).toMatchObject({ x: expect.closeTo(1.5, 6), y: expect.closeTo(0.8, 6), z: 0 });
    expect(e.distance).toBeCloseTo(Math.hypot(1.5, 0.8), 6);
    const line = v.host.parent.children.find((c) => (c as { isLine?: boolean }).isLine)!;
    expect(line.visible).toBe(true);
    click(v, ...px(-1, 0));
    expect(events).toHaveLength(1);
    expect(line.visible).toBe(false);
    click(v, ...px(-1, 1));
    expect(events).toHaveLength(2);
    expect((events[1] as MeasureToolEvent).distance).toBeCloseTo(1, 6);
    v.input(escape);
    expect(events[2]).toEqual({ tool: "measure", frameId: "map", start: null, end: null, distance: null });
    expect(line.visible).toBe(false);
  });

  test("a click on scene geometry measures to the geometry, not to the ground", async () => {
    const events: ToolEvent[] = [];
    const v = viewer((e) => events.push(e));
    const m = new MarkerDisplay("marker-array", {});
    v.add(m);
    m.feedArray({ markers: [marker(1, "box", 2)] } as never);
    await v.renderNow();
    v.setTool({ type: "measure" });
    click(v, ...px(0, 0));
    click(v, ...px(2, 0));
    const e = events[0] as MeasureToolEvent;
    // The cube's top face is at z = 0.25.
    expect(e.end!.z).toBeCloseTo(0.25, 2);
    expect(e.distance).toBeCloseTo(Math.hypot(2, 0.25), 2);
  });

  test("a press that drags is not a click, and the tool consumes the left button only", () => {
    const events: ToolEvent[] = [];
    const v = viewer((e) => events.push(e));
    v.setTool({ type: "measure" });
    v.input(down(10, 10));
    v.input(move(60, 60));
    v.input(up(60, 60));
    click(v, 100, 50);
    click(v, 150, 50);
    expect(events).toHaveLength(1);
    const dots = v.host.parent.children.find((c) => (c as { isPoints?: boolean }).isPoints) as unknown as { geometry: { drawRange: { count: number } } };
    expect(dots.geometry.drawRange.count).toBe(2);
    v.setTool(null);
    expect(v.host.parent.children.some((c) => c.userData["pickable"] === false)).toBe(false);
  });
});

describe("tool events cross a Worker as plain data", () => {
  test("select and measure events survive structured cloning unchanged", async () => {
    const events: ToolEvent[] = [];
    const v = viewer((e) => events.push(e));
    const d = topic(v, "point-cloud", { topic: "/cloud", colorBy: "intensity" });
    d.feed(cloud([[1, 0, 0, 2]]));
    await v.renderNow();
    v.setTool({ type: "select" });
    click(v, ...px(1, 0));
    v.setTool({ type: "measure" });
    click(v, ...px(0, 0));
    click(v, ...px(1, 0));
    expect(events).toHaveLength(2);
    for (const e of events) expect(structuredClone(e)).toEqual(e);
  });
});
