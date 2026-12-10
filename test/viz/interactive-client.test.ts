// Copyright 2026 Yadunund Vijay
// SPDX-License-Identifier: Apache-2.0

// The interactive marker client's state machine (as interactive_markers' InteractiveMarkerClient): waiting for the
// server, the initial request and its repetition, updates queued meanwhile and pruned by the answer's sequence number,
// updates in order, resets on a gap, a new server id, a lost server or a transform that cannot be found; the
// completion of markers (arrows, rings, names, title); the context menu tree.

import { describe, expect, test } from "vitest";
import {
  autoComplete,
  InteractionMode,
  InteractiveMarkerClient,
  makeTitle,
  MarkerType,
  menuTree,
  OrientationMode,
  UpdateType,
  type GetInteractiveMarkersResponse,
  type InteractiveMarkerMsg,
  type InteractiveMarkerUpdateMsg,
  type Readiness,
} from "../../src/viz/index.js";

function marker(name: string, controls: Partial<InteractiveMarkerMsg["controls"][number]>[] = [{}]): InteractiveMarkerMsg {
  return {
    header: { stamp: { sec: 0, nanosec: 0 }, frame_id: "map" },
    pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 0 } },
    name,
    description: "",
    scale: 0,
    menu_entries: [],
    controls: controls.map((c) => ({
      name: "",
      orientation: { x: 0, y: 0, z: 0, w: 0 },
      orientation_mode: 0,
      interaction_mode: 0,
      always_visible: false,
      markers: [],
      independent_marker_orientation: false,
      description: "",
      ...c,
    })),
  };
}

function update(seq: number, extra: Partial<InteractiveMarkerUpdateMsg> = {}): InteractiveMarkerUpdateMsg {
  return { server_id: "srv", seq_num: BigInt(seq), type: UpdateType.UPDATE, markers: [], poses: [], erases: [], ...extra };
}

function response(seq: number, names: string[] = ["a"]): GetInteractiveMarkersResponse {
  return { sequence_number: BigInt(seq), markers: names.map((n) => marker(n)) };
}

interface Harness {
  client: InteractiveMarkerClient;
  ready: { value: boolean };
  readiness: { value: Readiness };
  clock: { value: number };
  requests: ((r: GetInteractiveMarkersResponse) => void)[];
  log: string[];
}

function harness(): Harness {
  const ready = { value: false };
  const readiness = { value: "ready" as Readiness };
  const clock = { value: 0 };
  const requests: ((r: GetInteractiveMarkersResponse) => void)[] = [];
  const log: string[] = [];
  const client = new InteractiveMarkerClient({
    serviceReady: () => ready.value,
    request: () => new Promise((resolve) => requests.push(resolve)),
    readiness: () => readiness.value,
    onInit: (r) => log.push(`init ${r.sequence_number} ${r.markers.map((m) => m.name).join(",")}`),
    onUpdate: (u) => log.push(`update ${u.seq_num}`),
    onReset: () => log.push("reset"),
    now: () => clock.value,
  });
  return { client, ready, readiness, clock, requests, log };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("InteractiveMarkerClient", () => {
  test("waits for the server, requests the markers, drops the updates the answer contains and applies the rest in order", async () => {
    const h = harness();
    h.client.tick();
    expect(h.client.state).toBe("idle");
    expect(h.requests).toHaveLength(0);
    h.ready.value = true;
    h.client.tick();
    expect(h.client.state).toBe("initializing");
    expect(h.requests).toHaveLength(1);
    for (const s of [4, 5, 6, 7]) h.client.handleUpdate(update(s));
    h.requests[0]!(response(5));
    await flush();
    h.client.tick();
    expect(h.client.state).toBe("running");
    expect(h.log).toEqual(["init 5 a"]);
    h.client.tick();
    expect(h.log).toEqual(["init 5 a", "update 6", "update 7"]);
    expect(h.client.stats().pruned).toBe(2);
    h.client.handleUpdate(update(8));
    h.client.tick();
    expect(h.log.at(-1)).toBe("update 8");
  });

  test("repeats the request after the timeout without an answer, and ignores an answer to a request made before a reset", async () => {
    const h = harness();
    h.ready.value = true;
    h.client.tick();
    h.clock.value = 500;
    h.client.tick();
    expect(h.requests).toHaveLength(1);
    h.clock.value = 1001;
    h.client.tick();
    expect(h.requests).toHaveLength(2);
    h.client.reset();
    h.requests[0]!(response(1, ["stale"]));
    await flush();
    h.client.tick();
    h.client.tick();
    expect(h.log.filter((l) => l.startsWith("init"))).toEqual([]);
    h.requests[2]!(response(1, ["fresh"]));
    await flush();
    h.client.tick();
    expect(h.log.at(-1)).toBe("init 1 fresh");
  });

  test("a gap in the sequence numbers resets and requests again; so does a new server id", async () => {
    const h = harness();
    h.ready.value = true;
    h.client.tick();
    h.requests[0]!(response(1));
    await flush();
    h.client.tick();
    h.client.handleUpdate(update(2));
    h.client.handleUpdate(update(4));
    expect(h.client.state).toBe("idle");
    expect(h.log).toEqual(["init 1 a", "reset"]);
    h.client.tick();
    expect(h.requests).toHaveLength(2);
    h.requests[1]!(response(4));
    await flush();
    h.client.tick();
    h.client.handleUpdate(update(5));
    h.client.handleUpdate(update(6, { server_id: "other" }));
    expect(h.log.at(-1)).toBe("reset");
    expect(h.client.stats().resets).toBe(2);
  });

  test("KEEP_ALIVE carries nothing and leaves the sequence alone", async () => {
    const h = harness();
    h.ready.value = true;
    h.client.tick();
    h.requests[0]!(response(1));
    await flush();
    h.client.tick();
    h.client.handleUpdate(update(2));
    h.client.handleUpdate({ ...update(99), type: UpdateType.KEEP_ALIVE });
    h.client.handleUpdate(update(3));
    h.client.tick();
    expect(h.log).toEqual(["init 1 a", "update 2", "update 3"]);
    expect(h.client.stats().keepAlives).toBe(1);
  });

  test("updates wait for their transforms; a transform that can never be found resets; a server that disappears resets", async () => {
    const h = harness();
    h.ready.value = true;
    h.client.tick();
    h.readiness.value = "wait";
    h.requests[0]!(response(1));
    await flush();
    h.client.tick();
    expect(h.client.state).toBe("initializing");
    h.readiness.value = "ready";
    h.client.tick();
    expect(h.client.state).toBe("running");
    h.readiness.value = "wait";
    h.client.handleUpdate(update(2));
    h.client.tick();
    expect(h.client.queued).toBe(1);
    h.readiness.value = "error";
    h.client.tick();
    expect(h.client.state).toBe("idle");
    expect(h.client.queued).toBe(0);
    h.readiness.value = "ready";
    h.client.tick();
    h.requests[1]!(response(5));
    await flush();
    h.client.tick();
    expect(h.client.state).toBe("running");
    h.ready.value = false;
    h.client.tick();
    expect(h.client.state).toBe("idle");
    expect(h.log.at(-1)).toBe("reset");
  });

  test("the queue keeps at most maxQueue updates, dropping the oldest", () => {
    const client = new InteractiveMarkerClient(
      { serviceReady: () => false, request: () => new Promise(() => undefined), readiness: () => "ready", onInit: () => undefined, onUpdate: () => undefined, onReset: () => undefined },
      { maxQueue: 3 },
    );
    for (let s = 1; s <= 5; s++) client.handleUpdate(update(s));
    expect(client.queued).toBe(3);
  });
});

describe("autoComplete", () => {
  test("defaults scale and orientations, adds two arrows to an empty MOVE_AXIS control and a ring to the rotating and planar ones", () => {
    const m = marker("m", [
      { name: "x", interaction_mode: InteractionMode.MOVE_AXIS },
      { name: "r", interaction_mode: InteractionMode.ROTATE_AXIS, orientation: { x: 0, y: 1, z: 0, w: 1 } },
      { name: "p", interaction_mode: InteractionMode.MOVE_PLANE },
      { name: "mr", interaction_mode: InteractionMode.MOVE_ROTATE },
      { name: "b", interaction_mode: InteractionMode.BUTTON },
      { name: "menu", interaction_mode: InteractionMode.MENU, description: "Options" },
    ]);
    autoComplete(m);
    expect(m.scale).toBe(1);
    expect(m.pose.orientation).toEqual({ x: 0, y: 0, z: 0, w: 1 });
    const [x, r, p, mr, b, menu] = m.controls;
    expect(x!.markers.map((k) => k.type)).toEqual([MarkerType.ARROW, MarkerType.ARROW]);
    expect(x!.markers[0]!.points.map((q) => q.x)).toEqual([0.5, 0.9]);
    expect(x!.markers[1]!.points.map((q) => q.x)).toEqual([-0.5, -0.9]);
    expect(x!.markers[0]!.scale).toEqual({ x: 0.15, y: 0.25, z: 0.2 });
    // The default colour is the control's x axis: red for x, green for the y axis (x turned a quarter about z).
    expect(x!.markers[0]!.color).toEqual({ r: 1, g: 0, b: 0, a: 0.5 });
    const q = r!.orientation;
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 12);
    expect(r!.markers[0]!.type).toBe(MarkerType.TRIANGLE_LIST);
    expect(r!.markers[0]!.points).toHaveLength(216);
    expect(r!.markers[0]!.colors).toHaveLength(72);
    expect(p!.markers[0]!.colors).toHaveLength(0);
    expect(mr!.markers[0]!.colors).toHaveLength(72);
    expect(b!.markers).toHaveLength(0);
    expect(menu!.markers[0]!.type).toBe(MarkerType.TEXT_VIEW_FACING);
    expect(menu!.markers[0]!.text).toBe("Options");
    expect(menu!.orientation_mode).toBe(OrientationMode.VIEW_FACING);
    for (const c of m.controls) for (const k of c.markers) expect(k.ns).toBe("m");
    const ids = m.controls.flatMap((c) => c.markers.map((k) => k.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("makes repeated control names unique, turns translucent handles opaque without transparency, and leaves a marker without controls alone", () => {
    const m = marker("m", [{ name: "a" }, { name: "a" }, { name: "a" }, { name: "x", interaction_mode: InteractionMode.MOVE_AXIS }]);
    autoComplete(m, false);
    expect(m.controls.map((c) => c.name)).toEqual(["a", "a_u0", "a_u1", "x"]);
    expect(m.controls[3]!.markers[0]!.color.a).toBe(1);
    const empty = marker("e", []);
    autoComplete(empty);
    expect(empty.scale).toBe(0);
  });

  test("the title is a view-facing NONE control, always visible, 1.4 scales up", () => {
    const m = marker("m");
    m.scale = 2;
    m.description = "Hello";
    const t = makeTitle(m);
    expect(t.interaction_mode).toBe(InteractionMode.NONE);
    expect(t.orientation_mode).toBe(OrientationMode.VIEW_FACING);
    expect(t.always_visible).toBe(true);
    expect(t.markers[0]!.text).toBe("Hello");
    expect(t.markers[0]!.pose.position.z).toBeCloseTo(2.8, 12);
  });
});

describe("menuTree", () => {
  test("nests entries under parents named before them, reads check boxes, disables commands and drops orphans", () => {
    const e = (id: number, parent_id: number, title: string, command_type = 0) => ({ id, parent_id, title, command: "", command_type });
    const { items, dropped } = menuTree([e(1, 0, "First"), e(2, 0, "Sub"), e(3, 2, "[x] Checked"), e(4, 2, "[ ] Unchecked"), e(5, 9, "Orphan"), e(6, 0, "Run", 1)]);
    expect(items.map((i) => i.title)).toEqual(["First", "Sub", "Run"]);
    expect(items[1]!.children.map((c) => [c.title, c.checked])).toEqual([
      ["Checked", true],
      ["Unchecked", false],
    ]);
    expect(items[0]!.checked).toBeNull();
    expect(items[2]!.enabled).toBe(false);
    expect(dropped).toEqual([5]);
  });
});
