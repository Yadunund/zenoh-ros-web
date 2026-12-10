// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The interactive-markers display: the drag math of every control type against a top-down camera, and the display in a
// viewer on the in-memory router against a scripted server (the tokens, queryable and topics of interactive_markers'
// server): the initial markers, drags through the viewer's input that publish POSE_UPDATE, MOUSE_DOWN and MOUSE_UP
// feedback, a button, a menu chosen through the viewer's menu API, server poses applied after a drag, a reset on a
// sequence gap, and the camera controls taking the pointer when a tool is selected or nothing is hit.

import { Quaternion, Ray, Vector2, Vector3 } from "three";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createCodecs, standardRegistry, typeHash } from "../../src/cdr/index.js";
import { createNode, encodeAttachment } from "../../src/ros/index.js";
import {
  ControlDragger,
  FeedbackType,
  InteractionMode,
  InteractiveMarkerDisplay,
  OrientationMode,
  Viewer,
  viewFacingOrientation,
  type ContextMenuRequest,
  type DragView,
  type FrameScheduler,
  type InteractiveMarkerMsg,
  type PoseQ,
  type RendererLike,
  type ViewInput,
} from "../../src/viz/index.js";
import { MemoryRouter } from "../ros/memory-transport.js";
import { stubGlyphCanvas } from "./fake-canvas.js";

/** A top-down view, 10 pixels to the metre: pixel (px, py) looks down at (px / 10, -py / 10). */
function topDown(): DragView {
  return {
    direction: new Vector3(0, 0, -1),
    up: new Vector3(0, 1, 0),
    right: new Vector3(1, 0, 0),
    ray: (x, y, out: Ray) => out.set(new Vector3(x / 10, -y / 10, 10), new Vector3(0, 0, -1)),
    toScreen: (p, out: Vector2) => out.set(p.x * 10, -p.y * 10),
  };
}

const at = (x: number, y: number): [number, number] => [x * 10, -y * 10];
const q = (axis: [number, number, number], angle: number): Quaternion => new Quaternion().setFromAxisAngle(new Vector3(...axis), angle);
const MODS = { shift: false, ctrl: false };

function dragger(mode: number, orientation = new Quaternion(), orientationMode: number = OrientationMode.INHERIT): ControlDragger {
  return new ControlDragger({ mode, orientation, orientationMode, independent: false });
}

function pose(position = new Vector3(), orientation = new Quaternion()): PoseQ {
  return { position, orientation };
}

describe("control drags", () => {
  const view = topDown();
  // The control's x axis is the axis; a quarter turn about y makes it z (the plane is then horizontal), about z makes it y.
  const zAxis = q([0, 1, 0], -Math.PI / 2);
  const yAxis = q([0, 0, 1], Math.PI / 2);

  test("MOVE_AXIS follows the pointer's projection onto the axis; INHERIT turns the axis with the marker, FIXED does not", () => {
    const p = pose();
    const d = dragger(InteractionMode.MOVE_AXIS);
    d.begin(view, ...at(0.7, 0), new Vector3(0.7, 0, 0), p, MODS);
    expect(d.move(view, ...at(3.7, 4), MODS)).toBe(true);
    expect(p.position.x).toBeCloseTo(3, 9);
    expect(p.position.y).toBeCloseTo(0, 9);
    const turned = pose(new Vector3(), q([0, 0, 1], Math.PI / 2));
    const inherit = dragger(InteractionMode.MOVE_AXIS);
    inherit.begin(view, ...at(0, 0.7), new Vector3(0, 0.7, 0), turned, MODS);
    inherit.move(view, ...at(3, 2.7), MODS);
    expect(turned.position.x).toBeCloseTo(0, 9);
    expect(turned.position.y).toBeCloseTo(2, 9);
    const fixed = pose(new Vector3(), q([0, 0, 1], Math.PI / 2));
    const f = dragger(InteractionMode.MOVE_AXIS, new Quaternion(), OrientationMode.FIXED);
    f.begin(view, ...at(0.7, 0), new Vector3(0.7, 0, 0), fixed, MODS);
    f.move(view, ...at(2.7, 2), MODS);
    expect(fixed.position.x).toBeCloseTo(2, 9);
    expect(fixed.position.y).toBeCloseTo(0, 9);
  });

  test("MOVE_PLANE follows the pointer on the plane through the grabbed point", () => {
    const p = pose(new Vector3(1, 1, 0.5));
    const d = dragger(InteractionMode.MOVE_PLANE, zAxis);
    d.begin(view, ...at(1.2, 1), new Vector3(1.2, 1, 0.5), p, MODS);
    d.move(view, ...at(4.2, -1), MODS);
    expect(p.position.toArray().map((v) => +v.toFixed(9))).toEqual([4, -1, 0.5]);
  });

  test("ROTATE_AXIS turns about the axis from the grabbed point to the pointer and keeps the angle turned", () => {
    const p = pose();
    const d = dragger(InteractionMode.ROTATE_AXIS, zAxis);
    d.begin(view, ...at(1, 0), new Vector3(1, 0, 0), p, MODS);
    d.move(view, ...at(0, 2), MODS);
    const expected = q([0, 0, 1], Math.PI / 2);
    expect(p.orientation.angleTo(expected)).toBeLessThan(1e-6);
    expect(Math.abs(d.rotation)).toBeCloseTo(Math.PI / 2, 9);
    d.end();
    const fixed = dragger(InteractionMode.ROTATE_AXIS, zAxis, OrientationMode.FIXED);
    fixed.rotation = 0.25;
    expect(fixed.frameOrientation(new Quaternion(), null).angleTo(q([0, 0, 1], 0.25))).toBeLessThan(1e-6);
    expect(dragger(InteractionMode.ROTATE_AXIS, zAxis).frameOrientation(yAxis, null).angleTo(yAxis)).toBeLessThan(1e-6);
  });

  test("MOVE_ROTATE turns towards the pointer and moves along the radius", () => {
    const p = pose();
    const d = dragger(InteractionMode.MOVE_ROTATE, zAxis);
    d.begin(view, ...at(1, 0), new Vector3(1, 0, 0), p, MODS);
    d.move(view, ...at(0, 2), MODS);
    expect(p.orientation.angleTo(q([0, 0, 1], Math.PI / 2))).toBeLessThan(1e-6);
    expect(p.position.toArray().map((v) => +v.toFixed(9) + 0)).toEqual([0, 1, 0]);
  });

  test("MOVE_3D moves in the plane facing the camera, along the view ray with shift (re-grabbing when the modifier changes) and with the wheel", () => {
    const p = pose(new Vector3(0, 0, 1));
    const d = dragger(InteractionMode.MOVE_3D);
    d.begin(view, ...at(0, 0), new Vector3(0, 0, 1), p, MODS);
    d.move(view, ...at(2, 3), MODS);
    expect(p.position.toArray().map((v) => +v.toFixed(9))).toEqual([2, 3, 1]);
    d.move(view, 20, -30, { shift: true, ctrl: false });
    d.move(view, 20, -20, { shift: true, ctrl: false });
    // 10 pixels down the screen at the default 1 mm per pixel: towards the camera.
    expect(p.position.z).toBeCloseTo(1.01, 9);
    expect(p.position.x).toBeCloseTo(2, 9);
    // Releasing shift continues from the last pointer position: one metre right and up.
    d.move(view, ...at(3, 3), MODS);
    expect(p.position.x).toBeCloseTo(3, 6);
    expect(p.position.y).toBeCloseTo(4, 6);
    const z = p.position.z;
    expect(d.wheel(view, -100)).toBe(true);
    expect(p.position.z).toBeLessThan(z);
  });

  test("ROTATE_3D turns about the camera's up and right axes, and about the view direction with shift; MOVE_ROTATE_3D rotates with ctrl", () => {
    const p = pose();
    const d = dragger(InteractionMode.ROTATE_3D);
    d.begin(view, 0, 0, null, p, MODS);
    d.move(view, 75, 0, MODS);
    expect(p.orientation.angleTo(q([0, 1, 0], 75 * ((2 * 3.14) / 300)))).toBeLessThan(1e-6);
    const r = pose();
    const z = dragger(InteractionMode.ROTATE_3D);
    z.begin(view, 0, 0, null, r, { shift: true, ctrl: false });
    z.move(view, 0, 30, { shift: true, ctrl: false });
    expect(r.orientation.angleTo(q([0, 0, -1], 30 * ((2 * 3.14) / 300)))).toBeLessThan(1e-6);
    const m = pose();
    const mr = dragger(InteractionMode.MOVE_ROTATE_3D);
    mr.begin(view, 0, 0, new Vector3(), m, { shift: false, ctrl: true });
    mr.move(view, 30, 0, { shift: false, ctrl: true });
    expect(m.position.length()).toBe(0);
    expect(m.orientation.angleTo(new Quaternion())).toBeGreaterThan(0.1);
  });

  test("a VIEW_FACING frame puts the control's x axis along the view direction and its z axis up the screen", () => {
    const o = viewFacingOrientation(new Quaternion(), { direction: new Vector3(0, 0, -1), up: new Vector3(0, 1, 0) }, 0);
    expect(new Vector3(1, 0, 0).applyQuaternion(o).toArray().map((v) => +v.toFixed(9) + 0)).toEqual([0, 0, -1]);
    expect(new Vector3(0, 0, 1).applyQuaternion(o).toArray().map((v) => +v.toFixed(9) + 0)).toEqual([0, 1, 0]);
  });
});

// ---- the display on the in-memory router -------------------------------------------------------------

const registry = standardRegistry();
const codecs = createCodecs(registry);
const hash = (t: string): string => typeHash(registry, t);
const ZID = "cd".padEnd(32, "0");
const QOS = "::,100:,:,:,,";
const UPDATE_KEY = `0/im/update/visualization_msgs::msg::dds_::InteractiveMarkerUpdate_/${hash("visualization_msgs/msg/InteractiveMarkerUpdate")}`;
const FEEDBACK_KEY = `0/im/feedback/visualization_msgs::msg::dds_::InteractiveMarkerFeedback_/${hash("visualization_msgs/msg/InteractiveMarkerFeedback")}`;
const SERVICE_KEY = `0/im/get_interactive_markers/visualization_msgs::srv::dds_::GetInteractiveMarkers_/${hash("visualization_msgs/srv/GetInteractiveMarkers")}`;

type Feedback = { header: { frame_id: string }; client_id: string; marker_name: string; control_name: string; event_type: number; pose: { position: { x: number; y: number; z: number } }; menu_entry_id: number; mouse_point_valid: boolean };

class FakeServer {
  readonly feedback: Feedback[] = [];
  requests = 0;
  seq = 1n;
  private pubSeq = 1n;
  markers: InteractiveMarkerMsg[] = [];
  private readonly transport;
  constructor(router: MemoryRouter) {
    const t = (this.transport = router.connect());
    const entity = (id: number, rest: string): string => `@ros2_lv/0/${ZID}/1/${id}/${rest}`;
    t.declareToken(entity(1, "NN/%/%/interactive_server"));
    t.declareToken(entity(2, `SS/%/%/interactive_server/%im%get_interactive_markers/visualization_msgs::srv::dds_::GetInteractiveMarkers_/${hash("visualization_msgs/srv/GetInteractiveMarkers")}/::,10:,:,:,,`));
    t.declareToken(entity(3, `MP/%/%/interactive_server/%im%update/visualization_msgs::msg::dds_::InteractiveMarkerUpdate_/${hash("visualization_msgs/msg/InteractiveMarkerUpdate")}/${QOS}`));
    t.declareQueryable(SERVICE_KEY, (query) => {
      this.requests++;
      query.reply(codecs.encode("visualization_msgs/srv/GetInteractiveMarkers_Response", { sequence_number: this.seq, markers: this.markers }), { attachment: query.attachment });
      query.finish();
    });
    t.declareSubscriber(FEEDBACK_KEY, (sample) => this.feedback.push(codecs.decode<Feedback>("visualization_msgs/msg/InteractiveMarkerFeedback", sample.payload)));
  }

  publish(update: { poses?: unknown[]; markers?: unknown[]; erases?: string[] }, seq = ++this.seq): void {
    this.seq = seq;
    const msg = { server_id: "interactive_server", seq_num: seq, type: 1, markers: [], poses: [], erases: [], ...update };
    this.transport.put(UPDATE_KEY, codecs.encode("visualization_msgs/msg/InteractiveMarkerUpdate", msg), { attachment: encodeAttachment(this.pubSeq++, 1n, new Uint8Array(16).fill(3)) });
  }
}

function control(name: string, mode: number, extra: Partial<InteractiveMarkerMsg["controls"][number]> = {}): InteractiveMarkerMsg["controls"][number] {
  return { name, orientation: { x: 0, y: 0, z: 0, w: 1 }, orientation_mode: 0, interaction_mode: mode, always_visible: false, markers: [], independent_marker_orientation: false, description: "", ...extra };
}

function boxMarker(): InteractiveMarkerMsg["controls"][number]["markers"][number] {
  return codecs.decode("visualization_msgs/msg/Marker", codecs.encode("visualization_msgs/msg/Marker", { type: 1, scale: { x: 0.45, y: 0.45, z: 0.45 }, color: { r: 0.5, g: 0.5, b: 0.5, a: 1 } }));
}

function imMarker(name: string, x: number, controls: InteractiveMarkerMsg["controls"], menu = false): InteractiveMarkerMsg {
  return {
    header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" },
    pose: { position: { x, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    name,
    description: "",
    scale: 1,
    menu_entries: menu
      ? [
          { id: 1, parent_id: 0, title: "First", command: "", command_type: 0 },
          { id: 2, parent_id: 0, title: "Sub", command: "", command_type: 0 },
          { id: 3, parent_id: 2, title: "Deep", command: "", command_type: 0 },
        ]
      : [],
    controls,
  };
}

class FakeScheduler implements FrameScheduler {
  private next = 1;
  readonly pending = new Map<number, (t: number) => void>();
  request(cb: (t: number) => void): number {
    const h = this.next++;
    this.pending.set(h, cb);
    return h;
  }
  cancel(h: number): void {
    this.pending.delete(h);
  }
  frame(t = 16): void {
    const run = [...this.pending.values()];
    this.pending.clear();
    for (const cb of run) cb(t);
  }
}

const renderer: RendererLike = { render: () => undefined, setSize: () => undefined, setPixelRatio: () => undefined, dispose: () => undefined };

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const pointer = (type: "pointerdown" | "pointermove" | "pointerup", [x, y]: [number, number], button = 0, buttons = type === "pointerup" ? 0 : button === 2 ? 2 : 1, extra: Partial<ViewInput> = {}): ViewInput => ({ type, x, y, button, buttons, shift: false, ctrl: false, ...extra }) as ViewInput;

async function setup(markers: InteractiveMarkerMsg[]) {
  stubGlyphCanvas();
  const router = new MemoryRouter();
  const server = new FakeServer(router);
  server.markers = markers;
  const node = createNode(router.connect(), { name: "viz" });
  const scheduler = new FakeScheduler();
  const menus: ContextMenuRequest[] = [];
  const errors: unknown[] = [];
  const viewer = new Viewer({ renderer, node, scheduler, width: 400, height: 400, fixedFrame: "map", view: { mode: "topdown", scale: 40, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } }, onContextMenu: (r) => menus.push(r), onError: (e) => errors.push(e) });
  const handle = viewer.addDisplay("interactive-markers", { namespace: "/im/update" });
  scheduler.frame();
  // The display reaches its server through the graph; then the frame draws the markers.
  await until(() => viewer.host.display(handle.id) !== undefined && (viewer.host.display(handle.id) as InteractiveMarkerDisplay).markerNames().length === markers.length);
  scheduler.frame();
  const display = viewer.host.display(handle.id) as InteractiveMarkerDisplay;
  /** The pixel of a point of the fixed frame. */
  const px = (x: number, y: number, z = 0): [number, number] => {
    const v = new Vector3(x, y, z).project(viewer.camera);
    return [((v.x + 1) / 2) * 400, ((1 - v.y) / 2) * 400];
  };
  return { router, server, node, scheduler, viewer, display, menus, errors, px };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("interactive-markers display", () => {
  test("gets the markers, drags a MOVE_AXIS arrow through the viewer's input and publishes the feedback RViz publishes", async () => {
    const { server, scheduler, viewer, display, px, errors } = await setup([imMarker("m", 0, [control("box", InteractionMode.NONE, { markers: [boxMarker()], always_visible: true }), control("move_x", InteractionMode.MOVE_AXIS)])]);
    expect(display.state).toBe("running");
    expect(display.stats().messages).toBe(1);
    const viewBefore = JSON.stringify(viewer.getView());
    viewer.input(pointer("pointerdown", px(0.7, 0)));
    for (let i = 1; i <= 4; i++) {
      viewer.input(pointer("pointermove", px(0.7 + i * 0.5, 0.8)));
      scheduler.frame(16 * (i + 1));
    }
    viewer.input(pointer("pointerup", px(2.7, 0.8)));
    scheduler.frame(200);
    await until(() => server.feedback.length >= 5);
    expect(JSON.stringify(viewer.getView())).toBe(viewBefore);
    const types = server.feedback.map((f) => f.event_type);
    expect(types.slice(0, 2)).toEqual([FeedbackType.POSE_UPDATE, FeedbackType.MOUSE_DOWN]);
    expect(types.slice(-2)).toEqual([FeedbackType.POSE_UPDATE, FeedbackType.MOUSE_UP]);
    expect(types.filter((t) => t === FeedbackType.POSE_UPDATE).length).toBeGreaterThanOrEqual(3);
    const last = server.feedback.at(-1) as Feedback;
    expect(last.marker_name).toBe("m");
    expect(last.control_name).toBe("move_x");
    expect(last.client_id).toBe("/viz");
    expect(last.header.frame_id).toBe("map");
    // Nothing is under the pointer at the release; the press hit the arrow.
    expect(last.mouse_point_valid).toBe(false);
    expect(server.feedback[1]!.mouse_point_valid).toBe(true);
    expect(last.pose.position.x).toBeCloseTo(2, 2);
    expect(last.pose.position.y).toBeCloseTo(0, 6);
    expect(display.marker("m")?.pose.position.x).toBeCloseTo(2, 2);
    expect(errors).toEqual([]);
  });

  test("a press on nothing goes to the camera; a selected tool hides the controls from the pointer", async () => {
    const { server, viewer, px, scheduler } = await setup([imMarker("m", 0, [control("move_x", InteractionMode.MOVE_AXIS)])]);
    const before = JSON.stringify(viewer.getView());
    viewer.input(pointer("pointerdown", px(3, 3)));
    viewer.input(pointer("pointermove", px(3.5, 3.5)));
    viewer.input(pointer("pointerup", px(3.5, 3.5)));
    expect(JSON.stringify(viewer.getView())).not.toBe(before);
    viewer.setView({ mode: "topdown", scale: 40, yaw: Math.PI / 2, target: { x: 0, y: 0, z: 0 } });
    viewer.setTool({ type: "measure" });
    scheduler.frame();
    viewer.input(pointer("pointerdown", px(0.7, 0)));
    viewer.input(pointer("pointerup", px(0.7, 0)));
    await new Promise((r) => setTimeout(r, 50));
    expect(server.feedback).toEqual([]);
  });

  test("a button click publishes BUTTON_CLICK; a right click opens the menu and the choice publishes MENU_SELECT", async () => {
    const { server, viewer, menus, px, scheduler } = await setup([imMarker("b", 0, [control("click", InteractionMode.BUTTON, { markers: [boxMarker()] })], true)]);
    viewer.input(pointer("pointerdown", px(0, 0)));
    viewer.input(pointer("pointerup", px(0, 0)));
    await until(() => server.feedback.length >= 4);
    expect(server.feedback.map((f) => f.event_type)).toEqual([FeedbackType.POSE_UPDATE, FeedbackType.MOUSE_DOWN, FeedbackType.POSE_UPDATE, FeedbackType.MOUSE_UP, FeedbackType.BUTTON_CLICK]);
    const zoomBefore = viewer.getView().scale;
    viewer.input(pointer("pointerdown", px(0, 0), 2));
    viewer.input(pointer("pointermove", px(0, -1), 2));
    viewer.input(pointer("pointerup", px(0, -1), 2));
    scheduler.frame();
    expect(viewer.getView().scale).toBe(zoomBefore);
    expect(menus).toHaveLength(1);
    const menu = menus[0] as ContextMenuRequest;
    expect(menu.items.map((i) => i.title)).toEqual(["First", "Sub"]);
    expect(menu.items[1]!.children.map((i) => i.id)).toEqual([3]);
    viewer.selectMenuEntry(menu.menuId, 3);
    await until(() => server.feedback.some((f) => f.event_type === FeedbackType.MENU_SELECT));
    const select = server.feedback.find((f) => f.event_type === FeedbackType.MENU_SELECT) as Feedback;
    expect(select.menu_entry_id).toBe(3);
    expect(select.control_name).toBe("click");
  });

  test("server poses move a marker, wait while it is dragged, and a sequence gap makes the display request the markers again", async () => {
    const { server, viewer, display, px, scheduler } = await setup([imMarker("m", 0, [control("move_x", InteractionMode.MOVE_AXIS)])]);
    server.publish({ poses: [{ header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" }, pose: { position: { x: 0, y: 1, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }, name: "m" }] });
    await until(() => display.marker("m")?.pose.position.y === 1);
    scheduler.frame();
    viewer.input(pointer("pointerdown", px(0.7, 1)));
    server.publish({ poses: [{ header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" }, pose: { position: { x: 5, y: 5, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }, name: "m" }] });
    await new Promise((r) => setTimeout(r, 50));
    expect(display.marker("m")?.pose.position.x).toBe(0);
    viewer.input(pointer("pointerup", px(0.7, 1)));
    expect(display.marker("m")?.pose.position.x).toBe(5);
    const requests = server.requests;
    server.publish({}, server.seq + 5n);
    await until(() => server.requests > requests);
    await until(() => display.state === "running" && display.markerNames().length === 1);
    expect(display.clientStats()?.resets).toBeGreaterThanOrEqual(1);
  });
});
